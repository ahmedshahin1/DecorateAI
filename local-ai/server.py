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
         ->   image/png  (headers: X-Model, X-Device, X-Seconds)

Security: binds to localhost only; inputs are size-limited; no file paths or
URLs are accepted from callers.
"""
from __future__ import annotations

import base64
import io
import os
import threading
import time

import numpy as np
import torch
from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse, Response
from PIL import Image, ImageFilter, ImageOps
from pydantic import BaseModel, Field

MODELS_DIR = os.environ.get("LOCAL_AI_MODELS_DIR", os.path.join(os.path.dirname(__file__), "..", ".data", "models"))
BASE_MODEL = os.environ.get("LOCAL_AI_BASE_MODEL", "SimianLuo/LCM_Dreamshaper_v7")
CONTROLNET = os.environ.get("LOCAL_AI_CONTROLNET", "lllyasviel/control_v11p_sd15_canny")
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
DTYPE = torch.float16 if DEVICE == "cuda" else torch.float32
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


@app.get("/health")
def health():
    return {"ok": True, "device": DEVICE, "model": f"{BASE_MODEL}+{CONTROLNET}", "loaded": _pipe is not None}


@app.post("/render")
def render(req: RenderRequest):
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


@app.exception_handler(Exception)
def on_error(_req, exc):  # never leak internals
    return JSONResponse(status_code=500, content={"error": type(exc).__name__})


if __name__ == "__main__":
    import uvicorn

    if os.environ.get("LOCAL_AI_PRELOAD", "1") == "1":
        threading.Thread(target=get_pipe, daemon=True).start()
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("LOCAL_AI_PORT", "7861")), log_level="warning")
