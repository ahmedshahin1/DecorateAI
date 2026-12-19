"""
Decorate AI — local image engine (free, offline, no account, no daily limit).

Model: LCM Dreamshaper v7 (MIT licence, Stable Diffusion 1.5 family, 4-step LCM)
     + ControlNet Canny v1.1 (OpenRAIL) driven by the edges of the client's
       real room photo, so walls, windows, doors and perspective are kept.

Runs on CPU (≈20–60 s per image on 4 cores) or an NVIDIA GPU automatically.

Start:   python local-ai/server.py            (listens on 127.0.0.1:7861)
API:     GET  /health
         POST /render  JSON {image_b64, prompt, negative_prompt?, width?, height?,
                             steps?, strength?, control_scale?, seed?}
         POST /inpaint JSON {image_b64, mask_b64, depth_b64?, prompt, strength?, depth_scale?,
                             edge_scale?, ...}  masked generation (depth + edge ControlNets)
         ->   image/png  (headers: X-Model, X-Device, X-Seconds)
         POST /reconstruct3d JSON {image_b64 (RGBA product cut-out), dims_cm?: {w,h,d}, fit?, method?,
                             round_hint?, mc_resolution?, texture_size?, roughness?, metalness?}
         ->   JSON {glb_b64, input_b64, texture_b64, stats}  real textured 3-D mesh: surface of revolution
              for round products with a symmetric silhouette, otherwise TripoSR (MIT) image-to-3D
         POST /mesh3d/probe JSON {image_b64}  -> silhouette analysis for the strategy selector
         POST /mesh3d/build JSON {image_b64, strategy: revolve|hull|panel|slab_table, dims_cm, params}
         ->   JSON {glb_b64, input_b64, texture_b64, stats}  product-specific builders (mesh_strategies.py)

Security: binds to localhost only; inputs are size-limited; no file paths or
URLs are accepted from callers.
"""
from __future__ import annotations

import base64
import io
import os
import threading
from typing import Any
import time

import sys

import numpy as np
import torch
from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse, Response
from PIL import Image, ImageFilter, ImageOps
from pydantic import BaseModel, Field

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
MODELS_DIR = os.environ.get("LOCAL_AI_MODELS_DIR", os.path.join(os.path.dirname(__file__), "..", ".data", "models"))
BASE_MODEL = os.environ.get("LOCAL_AI_BASE_MODEL", "SimianLuo/LCM_Dreamshaper_v7")
CONTROLNET = os.environ.get("LOCAL_AI_CONTROLNET", "lllyasviel/control_v11p_sd15_canny")
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
DTYPE = torch.float16 if DEVICE == "cuda" else torch.float32
CONTROLNET_DEPTH = os.environ.get("LOCAL_AI_CONTROLNET_DEPTH", "lllyasviel/control_v11f1p_sd15_depth")
MAX_B64 = 16 * 1024 * 1024

if DEVICE == "cpu":
    torch.set_num_threads(max(1, os.cpu_count() or 1))

_pipe = None
_lock = threading.Lock()


def get_pipe():
    """Loads the pipeline once (first call downloads ~4.5 GB into .data/models)."""
    global _pipe
    if _pipe is None:
        from diffusers import ControlNetModel, LCMScheduler, StableDiffusionControlNetImg2ImgPipeline

        controlnet = ControlNetModel.from_pretrained(CONTROLNET, cache_dir=MODELS_DIR, torch_dtype=DTYPE, variant="fp16")
        pipe = StableDiffusionControlNetImg2ImgPipeline.from_pretrained(
            BASE_MODEL, controlnet=controlnet, cache_dir=MODELS_DIR, torch_dtype=DTYPE, safety_checker=None, requires_safety_checker=False
        )
        pipe.scheduler = LCMScheduler.from_config(pipe.scheduler.config)
        pipe.set_progress_bar_config(disable=True)
        pipe.to(DEVICE)
        _pipe = pipe
    return _pipe


def canny_edges(img: Image.Image, low: int = 60, high: int = 160) -> Image.Image:
    """Dependency-free Canny-like edge map (Sobel magnitude + hysteresis threshold)."""
    g = np.asarray(img.convert("L").filter(ImageFilter.GaussianBlur(1.2)), dtype=np.float32)
    gx = np.zeros_like(g)
    gy = np.zeros_like(g)
    gx[:, 1:-1] = g[:, 2:] - g[:, :-2]
    gy[1:-1, :] = g[2:, :] - g[:-2, :]
    mag = np.hypot(gx, gy)
    mag = mag / (mag.max() + 1e-6) * 255
    strong = mag >= high * 0.5
    weak = (mag >= low * 0.5) & ~strong
    # keep weak pixels touching strong ones (one dilation pass)
    near = np.zeros_like(strong)
    near[1:-1, 1:-1] = strong[:-2, 1:-1] | strong[2:, 1:-1] | strong[1:-1, :-2] | strong[1:-1, 2:]
    edges = strong | (weak & near)
    return Image.fromarray((edges * 255).astype(np.uint8)).convert("RGB")


_inpaint = None


def get_inpaint():
    """Masked generation with depth + edge ControlNets, sharing the loaded SD weights (+0.7 GB for depth)."""
    global _inpaint
    if _inpaint is None:
        from diffusers import ControlNetModel, StableDiffusionControlNetInpaintPipeline
        from diffusers.pipelines.controlnet import MultiControlNetModel

        base = get_pipe()
        depth = ControlNetModel.from_pretrained(CONTROLNET_DEPTH, cache_dir=MODELS_DIR, torch_dtype=DTYPE, variant="fp16")
        comps = {k: v for k, v in base.components.items() if k != "controlnet"}
        pipe = StableDiffusionControlNetInpaintPipeline(**comps, controlnet=MultiControlNetModel([depth, base.controlnet]))
        pipe.set_progress_bar_config(disable=True)
        pipe.to(DEVICE)
        _inpaint = pipe
    return _inpaint


def _decode(b64: str, mode: str) -> Image.Image:
    raw = base64.b64decode(b64.split(",")[-1], validate=False)
    return ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert(mode)


class InpaintRequest(BaseModel):
    """Regenerates only the white part of `mask_b64`, guided by a depth map (near = white) and the image edges.

    Used for: (1) illustrative furniture drawn into proxy boxes (strength 1), (2) harmonising the light,
    contact shadows and edges around placed products (strength ~0.45), (3) completing hidden parts of a
    product photo (amodal completion; the result is labelled estimated geometry by the caller).
    """

    image_b64: str = Field(max_length=MAX_B64)
    mask_b64: str = Field(max_length=MAX_B64)
    depth_b64: str | None = Field(default=None, max_length=MAX_B64)
    prompt: str = Field(max_length=2000)
    negative_prompt: str = Field(default="blurry, distorted, deformed, floating furniture, duplicate objects, text, watermark, people, cartoon, low quality", max_length=1000)
    width: int = Field(default=768, ge=256, le=1024)
    height: int = Field(default=576, ge=256, le=1024)
    steps: int = Field(default=6, ge=2, le=12)
    strength: float = Field(default=1.0, ge=0.2, le=1.0)
    depth_scale: float = Field(default=0.7, ge=0.0, le=1.5)
    edge_scale: float = Field(default=0.5, ge=0.0, le=1.5)
    edges_outside_mask_only: bool = True  # free the model inside the mask (e.g. a sofa over floor boards)
    guidance: float = Field(default=1.6, ge=1.0, le=4.0)
    seed: int = Field(default=1, ge=0, le=2**31 - 1)


class RenderRequest(BaseModel):
    image_b64: str = Field(max_length=MAX_B64)
    prompt: str = Field(max_length=2000)
    negative_prompt: str = Field(default="empty room, bare floor, extra windows, extra doors, blurry, distorted, deformed furniture, text, watermark, people, low quality", max_length=1000)
    width: int = Field(default=768, ge=256, le=1024)
    height: int = Field(default=512, ge=256, le=1024)
    steps: int = Field(default=6, ge=2, le=12)
    strength: float = Field(default=0.95, ge=0.3, le=1.0)
    control_scale: float = Field(default=0.6, ge=0.0, le=1.5)
    control_end: float = Field(default=0.6, ge=0.1, le=1.0)
    guidance: float = Field(default=1.8, ge=1.0, le=4.0)
    seed: int = Field(default=1, ge=0, le=2**31 - 1)


app = FastAPI(title="Decorate local image engine")


def _cached(repo: str, fname: str) -> bool:
    """True when the model file is on disk (Hugging Face cache layout, as the app's verified installer writes it)."""
    import glob
    return bool(glob.glob(os.path.join(MODELS_DIR, "models--" + repo.replace("/", "--"), "snapshots", "*", fname)))


def refine_installed() -> bool:
    """The optional photo-refinement pack (SD 1.5 LCM + edge and depth ControlNets). Never downloaded implicitly."""
    return _cached(BASE_MODEL, "model_index.json") and _cached(CONTROLNET, "config.json") and _cached(CONTROLNET_DEPTH, "config.json")


@app.get("/health")
def health():
    refine = refine_installed()
    return {
        "ok": True, "device": DEVICE, "model": f"{BASE_MODEL}+{CONTROLNET}", "loaded": _pipe is not None,
        "inpaint": refine, "refine_installed": refine, "inpaint_loaded": _inpaint is not None, "reconstruct3d": True, "mesh_strategies": True,
        **_usage(),
    }


def _usage():
    try:
        import psutil

        p = psutil.Process()
        return {"rss_mb": round(p.memory_info().rss / 1e6), "cpu_percent": p.cpu_percent(interval=None), "pid": p.pid}
    except Exception:
        return {}


class MeshProbeRequest(BaseModel):
    image_b64: str = Field(max_length=MAX_B64)


class MeshBuildRequest(BaseModel):
    image_b64: str = Field(max_length=MAX_B64)
    strategy: str = Field(pattern="^(revolve|hull|panel|slab_table|round_table)$")
    dims_cm: dict[str, float | None] = Field(default_factory=dict)
    params: dict[str, Any] = Field(default_factory=dict)
    roughness: float = Field(default=0.75, ge=0.0, le=1.0)
    metalness: float = Field(default=0.0, ge=0.0, le=1.0)


_BUILD_PARAMS = {
    "revolve": {"side", "sweep", "hollow", "scale_by", "bottom_hidden", "inner_depth_cm", "delight_strength"},
    "hull": {"depth_cm", "fourfold", "opening", "fill_holes"},
    "panel": {"thickness_cm"},
    "slab_table": set(),
    "round_table": {"legs"},
}


def _decode_png(b64: str) -> bytes:
    try:
        raw = base64.b64decode(b64.split(",")[-1], validate=False)
        Image.open(io.BytesIO(raw)).verify()
        return raw
    except Exception:
        raise HTTPException(status_code=422, detail="Invalid image")


@app.post("/mesh3d/probe")
def mesh_probe(req: MeshProbeRequest):
    import mesh_strategies as ms

    try:
        return ms.probe(_decode_png(req.image_b64))
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))


@app.post("/mesh3d/build")
def mesh_build(req: MeshBuildRequest):
    import mesh_strategies as ms

    raw = _decode_png(req.image_b64)
    params = {k: v for k, v in req.params.items() if k in _BUILD_PARAMS[req.strategy]}
    kw: dict[str, Any] = {"dims_cm": req.dims_cm, "roughness": req.roughness, **params}
    if req.strategy in ("revolve", "hull"):
        kw["metalness"] = req.metalness
    try:
        res = getattr(ms, req.strategy)(raw, **kw)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    res["stats"]["strategy"] = req.strategy
    res["stats"]["mask_gap"] = mask_gap_of(raw)
    b64 = lambda b: base64.b64encode(b).decode()  # noqa: E731
    return {"glb_b64": b64(res["glb"]), "input_b64": b64(res["input_png"]), "texture_b64": b64(res["texture_png"]), "stats": res["stats"]}


def mask_gap_of(raw: bytes) -> float:
    from reconstruct3d import mask_gap

    return mask_gap(raw)


class Reconstruct3DRequest(BaseModel):
    image_b64: str = Field(max_length=MAX_B64)
    dims_cm: dict[str, float | None] | None = None
    fit: str = Field(default="height", pattern="^(height|width)$")
    mc_resolution: int = Field(default=192, ge=96, le=320)
    texture_size: int = Field(default=1024, ge=256, le=2048)
    roughness: float = Field(default=0.7, ge=0.0, le=1.0)
    metalness: float = Field(default=0.0, ge=0.0, le=1.0)
    method: str = Field(default="auto", pattern="^(auto|triposr|revolve)$")
    round_hint: bool = False  # the catalog describes the product as round (lamp, column, globe, round pot…)
    # Image for the image-to-3D model when the surface of revolution does not apply (e.g. the completed asset,
    # while image_b64 is the authentic cut-out whose hidden side symmetry completes exactly).
    fallback_image_b64: str | None = Field(default=None, max_length=MAX_B64)


_recon_lock = threading.Lock()


@app.post("/reconstruct3d")
def reconstruct3d(req: Reconstruct3DRequest):
    """Image-to-3D for one product cut-out. Single-flight: one reconstruction at a time."""
    from reconstruct3d import axisymmetry, mask_gap, reconstruct, revolve

    try:
        raw = base64.b64decode(req.image_b64.split(",")[-1], validate=False)
        Image.open(io.BytesIO(raw)).verify()
    except Exception:
        raise HTTPException(status_code=422, detail="Invalid image")
    sym = axisymmetry(raw) if req.method != "triposr" else None
    use_revolve = req.method == "revolve" or (req.method == "auto" and req.round_hint and bool(sym and sym["ok"]))
    if not use_revolve and req.fallback_image_b64:
        try:
            raw = base64.b64decode(req.fallback_image_b64.split(",")[-1], validate=False)
            Image.open(io.BytesIO(raw)).verify()
        except Exception:
            raise HTTPException(status_code=422, detail="Invalid fallback image")
    with _recon_lock:
        if use_revolve:
            res = revolve(raw, dims_cm=req.dims_cm, roughness=req.roughness, metalness=req.metalness)
        else:
            res = reconstruct(
                raw, models_dir=MODELS_DIR, device=DEVICE, dims_cm=req.dims_cm, fit=req.fit, mc_resolution=req.mc_resolution,
                texture_size=req.texture_size, roughness=req.roughness, metalness=req.metalness,
            )
            if sym is not None:
                res["stats"]["symmetry"] = sym
        res["stats"]["source_image"] = "primary" if use_revolve or not req.fallback_image_b64 else "fallback"
        res["stats"]["mask_gap"] = mask_gap(raw)
    b64 = lambda b: base64.b64encode(b).decode()  # noqa: E731
    return {"glb_b64": b64(res["glb"]), "input_b64": b64(res["input_png"]), "texture_b64": b64(res["texture_png"]), "stats": res["stats"]}


@app.post("/render")
def render(req: RenderRequest):
    if not refine_installed():
        raise HTTPException(status_code=503, detail="photo-refinement models not installed (optional pack, Settings → AI engine)")
    try:
        raw = base64.b64decode(req.image_b64.split(",")[-1], validate=False)
        room = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
    except Exception:
        raise HTTPException(status_code=422, detail="Invalid image")
    w, h = (req.width // 8) * 8, (req.height // 8) * 8
    room = room.resize((w, h), Image.LANCZOS)
    control = canny_edges(room)
    started = time.time()
    with _lock:  # one render at a time: predictable memory on a laptop
        pipe = get_pipe()
        out = pipe(
            prompt=req.prompt,
            negative_prompt=req.negative_prompt,
            image=room,
            control_image=control,
            num_inference_steps=req.steps,
            strength=req.strength,
            guidance_scale=req.guidance,
            controlnet_conditioning_scale=req.control_scale,
            control_guidance_end=req.control_end,
            generator=torch.Generator(device="cpu").manual_seed(req.seed),
            width=w,
            height=h,
        ).images[0]
    buf = io.BytesIO()
    out.save(buf, format="PNG")
    return Response(
        content=buf.getvalue(),
        media_type="image/png",
        headers={"X-Model": "lcm-dreamshaper-v7+controlnet-canny", "X-Device": DEVICE, "X-Seconds": f"{time.time() - started:.1f}"},
    )


@app.post("/inpaint")
def inpaint(req: InpaintRequest):
    if not refine_installed():
        raise HTTPException(status_code=503, detail="photo-refinement models not installed (optional pack, Settings → AI engine)")
    try:
        img = _decode(req.image_b64, "RGB")
        mask = _decode(req.mask_b64, "L")
        depth = _decode(req.depth_b64, "RGB") if req.depth_b64 else None
    except Exception:
        raise HTTPException(status_code=422, detail="Invalid image")
    w, h = (req.width // 8) * 8, (req.height // 8) * 8
    img = img.resize((w, h), Image.LANCZOS)
    mask = mask.resize((w, h), Image.BILINEAR)
    edges = canny_edges(img)
    if req.edges_outside_mask_only:
        keep = np.asarray(mask, dtype=np.float32) < 128
        edges = Image.fromarray((np.asarray(edges)[:, :, 0] * keep).astype(np.uint8)).convert("RGB")
    depth_img = depth.resize((w, h), Image.BILINEAR) if depth is not None else Image.new("RGB", (w, h), (128, 128, 128))
    started = time.time()
    with _lock:
        pipe = get_inpaint()
        out = pipe(
            prompt=req.prompt,
            negative_prompt=req.negative_prompt,
            image=img,
            mask_image=mask,
            control_image=[depth_img, edges],
            num_inference_steps=req.steps,
            strength=req.strength,
            guidance_scale=req.guidance,
            controlnet_conditioning_scale=[req.depth_scale if depth is not None else 0.0, req.edge_scale],
            generator=torch.Generator(device="cpu").manual_seed(req.seed),
            width=w,
            height=h,
        ).images[0]
    buf = io.BytesIO()
    out.save(buf, format="PNG")
    return Response(
        content=buf.getvalue(),
        media_type="image/png",
        headers={"X-Model": "lcm-dreamshaper-v7+controlnet-depth+canny (masked)", "X-Device": DEVICE, "X-Seconds": f"{time.time() - started:.1f}"},
    )


@app.exception_handler(Exception)
def on_error(_req, exc):  # never leak internals
    return JSONResponse(status_code=500, content={"error": type(exc).__name__})


def _exit_with_parent() -> None:
    """Desktop app: stop the engine when the app's process ends (closed or crashed).

    Watches the parent's process id, not stdin: on Windows a pending read on the stdin pipe blocks subprocess
    creation in other threads (Popen duplicates the std handles), which stalled the 3-D builders.
    """
    try:
        ppid = int(os.environ.get("LOCAL_AI_PARENT_PID", "0") or 0)
    except ValueError:
        return
    if ppid <= 0:
        return
    if os.name == "nt":
        import ctypes

        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(0x00100000, False, ppid)  # SYNCHRONIZE
        if not handle:
            return  # cannot watch it; never guess that the app is gone
        kernel32.WaitForSingleObject(handle, 0xFFFFFFFF)
        os._exit(0)
    while True:
        time.sleep(2)
        if os.getppid() != ppid:
            os._exit(0)


if __name__ == "__main__":
    import uvicorn

    threading.Thread(target=_exit_with_parent, daemon=True).start()

    if os.environ.get("LOCAL_AI_PRELOAD", "1") == "1":
        threading.Thread(target=get_pipe, daemon=True).start()
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("LOCAL_AI_PORT", "7861")), log_level="warning")
