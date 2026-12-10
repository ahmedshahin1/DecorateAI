"""
Image-to-3D reconstruction of ONE catalog product (TripoSR, MIT, runs on CPU or CUDA).

    product cut-out (RGBA, from the asset library)
      → TripoSR: DINO image tokens → triplane transformer → NeRF-style density + colour field
      → marching cubes (scikit-image) → largest connected surface, consistent normals
      → UV unwrap (xatlas) → texture baked from the model's own colour field at each texel's 3-D point
      → orientation (glTF: +Y up, product front = +Z, ground origin at the centre of the base)
      → uniform scale to the catalog size (cm → metres; never stretched per axis)
      → GLB (geometry + UVs + baseColor texture + PBR material) + JSON report

The side of the product that the photo does not show is INFERRED by the model (estimated geometry); the report says
so and gives a confidence. Nothing here is manufacturer geometry.
"""
from __future__ import annotations

import io
import math
import os
import sys
import time
from typing import Any

import numpy as np
import torch
import trimesh
import xatlas
from PIL import Image

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "triposr"))
from tsr.system import TSR  # noqa: E402
from tsr.utils import resize_foreground  # noqa: E402

_MODEL: TSR | None = None


def _snapshot(models_dir: str, repo: str) -> str:
    from huggingface_hub import snapshot_download

    try:
        return snapshot_download(repo, cache_dir=models_dir, local_files_only=True, allow_patterns=["config.yaml", "model.ckpt"])
    except Exception:
        return snapshot_download(repo, cache_dir=models_dir, allow_patterns=["config.yaml", "model.ckpt"])


def get_model(models_dir: str, device: str) -> TSR:
    global _MODEL
    if _MODEL is None:
        # The DINO tokenizer fetches only its config.json; keep it in the same model cache.
        os.environ["TSR_CACHE_DIR"] = models_dir
        m = TSR.from_pretrained(_snapshot(models_dir, "stabilityai/TripoSR"), config_name="config.yaml", weight_name="model.ckpt")
        m.renderer.set_chunk_size(16384)
        m.to(device)
        m.eval()
        _MODEL = m
    return _MODEL


def _prepare(rgba: Image.Image, ratio: float = 0.85) -> Image.Image:
    """TripoSR input: the object centred, filling `ratio` of a square, on 50 % grey."""
    img = resize_foreground(rgba.convert("RGBA"), ratio)
    a = np.asarray(img).astype(np.float32) / 255.0
    rgb = a[:, :, :3] * a[:, :, 3:4] + (1 - a[:, :, 3:4]) * 0.5
    return Image.fromarray((rgb * 255).astype(np.uint8))


def _largest_part(mesh: trimesh.Trimesh) -> trimesh.Trimesh:
    """Drop floaters: keep connected pieces holding ≥ 8 % of the faces of the largest one."""
    parts = mesh.split(only_watertight=False)
    if len(parts) <= 1:
        return mesh
    parts = sorted(parts, key=lambda p: len(p.faces), reverse=True)
    keep = [p for p in parts if len(p.faces) >= 0.08 * len(parts[0].faces)]
    return trimesh.util.concatenate(keep)


def _bake_texture(model: TSR, scene_code: torch.Tensor, mesh: trimesh.Trimesh, size: int) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """xatlas UVs + colour of the model's field at the 3-D point under every texel (then seams dilated)."""
    vmap, faces, uvs = xatlas.parametrize(mesh.vertices.astype(np.float32), mesh.faces.astype(np.uint32))
    verts = mesh.vertices[vmap]
    tex_pos = np.zeros((size, size, 3), np.float32)
    filled = np.zeros((size, size), bool)
    px = uvs * (size - 1)
    for f in faces:
        a, b, c = px[f[0]], px[f[1]], px[f[2]]
        x0, x1 = int(max(0, math.floor(min(a[0], b[0], c[0])))), int(min(size - 1, math.ceil(max(a[0], b[0], c[0]))))
        y0, y1 = int(max(0, math.floor(min(a[1], b[1], c[1])))), int(min(size - 1, math.ceil(max(a[1], b[1], c[1]))))
        if x1 < x0 or y1 < y0:
            continue
        xs, ys = np.meshgrid(np.arange(x0, x1 + 1) + 0.5, np.arange(y0, y1 + 1) + 0.5)
        d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
        if abs(d) < 1e-12:
            continue
        w0 = ((b[1] - c[1]) * (xs - c[0]) + (c[0] - b[0]) * (ys - c[1])) / d
        w1 = ((c[1] - a[1]) * (xs - c[0]) + (a[0] - c[0]) * (ys - c[1])) / d
        w2 = 1 - w0 - w1
        inside = (w0 >= -0.02) & (w1 >= -0.02) & (w2 >= -0.02)
        if not inside.any():
            continue
        p = w0[..., None] * verts[f[0]] + w1[..., None] * verts[f[1]] + w2[..., None] * verts[f[2]]
        yy, xx = (ys[inside] - 0.5).astype(int), (xs[inside] - 0.5).astype(int)
        tex_pos[yy, xx] = p[inside]
        filled[yy, xx] = True
    colors = np.zeros((size, size, 3), np.float32)
    pts = torch.from_numpy(tex_pos[filled]).float().to(scene_code.device)
    with torch.no_grad():
        out = []
        for i in range(0, len(pts), 65536):
            out.append(model.renderer.query_triplane(model.decoder, pts[i : i + 65536], scene_code)["color"].cpu().numpy())
    colors[filled] = np.concatenate(out) if out else 0
    # Fill every empty texel with its nearest painted texel: mip-maps average across UV islands, so any black gutter
    # would bleed into the product as dark blotches.
    from scipy.ndimage import distance_transform_edt

    if (~filled).any() and filled.any():
        _, (iy, ix) = distance_transform_edt(~filled, return_indices=True)
        colors = colors[iy, ix]
    return verts, faces.astype(np.int64), uvs, np.clip(colors, 0, 1)


def _orient(mesh_vertices: np.ndarray) -> np.ndarray:
    """TripoSR frame (camera on +X looking at the origin, +Z up) → glTF frame (+Y up, front = +Z)."""
    x, y, z = mesh_vertices[:, 0], mesh_vertices[:, 1], mesh_vertices[:, 2]
    return np.stack([y, z, x], axis=1)


def _level_base(v: np.ndarray) -> tuple[np.ndarray, float]:
    """
    A product photographed from above is reconstructed tilted by the camera's elevation (tops facing the camera).
    Search the tilt about X (forward/back, up to 60°) and Z (sideways, up to 16°) that gives the largest flat contact
    with the floor — the convex-hull area of the vertices within 1.5 % of the height of the lowest point — preferring
    the smallest rotation on near-ties. Returns the levelled vertices and the forward tilt corrected (degrees).
    """
    from scipy.spatial import ConvexHull

    sub = v[:: max(1, len(v) // 12000)]
    best = (-1.0, 0.0, 0.0)
    for ax in range(-60, 61, 2):
        for az in range(-16, 17, 4):
            R = _rot(ax, az)
            w = sub @ R.T
            h = w[:, 1].max() - w[:, 1].min()
            low = w[w[:, 1] < w[:, 1].min() + 0.015 * h][:, [0, 2]]
            if len(low) < 8:
                continue
            try:
                area = ConvexHull(low).volume  # 2-D hull: "volume" is the area
            except Exception:
                continue
            score = area / (h * h + 1e-9) * (1 - 0.0015 * (abs(ax) + abs(az)))
            if score > best[0]:
                best = (score, ax, az)
    _, ax, az = best
    return v @ _rot(ax, az).T, float(ax)


def footprint_fill(mesh: trimesh.Trimesh, n: int = 64) -> float:
    """
    Top-down footprint of the surface, holes filled, as a share of its convex hull. A closed object (solid or a closed
    ring like a hollow pot) is ~1; an open shell — a single-photo failure where the back was never built — is low.
    """
    from scipy import ndimage
    from skimage.morphology import convex_hull_image

    pts = trimesh.sample.sample_surface(mesh, 30000)[0][:, [0, 2]]
    lo, hi = pts.min(0), pts.max(0)
    ij = np.clip(((pts - lo) / np.maximum(hi - lo, 1e-9) * (n - 1)).round().astype(int), 0, n - 1)
    occ = np.zeros((n, n), bool)
    occ[ij[:, 1], ij[:, 0]] = True
    occ = ndimage.binary_fill_holes(ndimage.binary_dilation(occ, iterations=1))
    hull = convex_hull_image(occ)
    return float(occ.sum() / max(1, hull.sum()))


def _rot(ax_deg: float, az_deg: float) -> np.ndarray:
    a, b = math.radians(ax_deg), math.radians(az_deg)
    Rx = np.array([[1, 0, 0], [0, math.cos(a), -math.sin(a)], [0, math.sin(a), math.cos(a)]])
    Rz = np.array([[math.cos(b), -math.sin(b), 0], [math.sin(b), math.cos(b), 0], [0, 0, 1]])
    return Rz @ Rx


def reconstruct(
    rgba_png: bytes,
    *,
    models_dir: str,
    device: str,
    dims_cm: dict[str, float | None] | None = None,
    fit: str = "height",
    mc_resolution: int = 192,
    texture_size: int = 1024,
    roughness: float = 0.7,
    metalness: float = 0.0,
) -> dict[str, Any]:
    t0 = time.time()
    timings: dict[str, float] = {}
    model = get_model(models_dir, device)
    timings["load"] = round(time.time() - t0, 1)
    src = Image.open(io.BytesIO(rgba_png)).convert("RGBA")
    inp = _prepare(src)
    t = time.time()
    with torch.no_grad():
        codes = model([inp], device=device)
    timings["triplane"] = round(time.time() - t, 1)
    t = time.time()
    mesh = model.extract_mesh(codes, has_vertex_color=False, resolution=mc_resolution)[0]
    raw_faces = len(mesh.faces)
    mesh = _largest_part(mesh)
    mesh.merge_vertices()
    mesh.remove_unreferenced_vertices()
    trimesh.repair.fix_normals(mesh)
    # Taubin smoothing removes the marching-cubes staircase without shrinking the shape.
    trimesh.smoothing.filter_taubin(mesh, lamb=0.5, nu=-0.53, iterations=12)
    timings["mesh"] = round(time.time() - t, 1)
    t = time.time()
    verts, faces, uvs, tex = _bake_texture(model, codes[0], mesh, texture_size)
    timings["texture"] = round(time.time() - t, 1)

    # Orientation + ground origin + catalog scale (uniform).
    v = _orient(verts)
    v, tilt = _level_base(v)
    lo, hi = v.min(0), v.max(0)
    v = v - np.array([(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2])
    size = v.max(0) - v.min(0)  # model units: x = width, y = height, z = depth
    target = {k: (float(x) if x else None) for k, x in (dims_cm or {}).items()}
    s = None
    if fit == "height" and target.get("h"):
        s = target["h"] / 100 / size[1]
    elif target.get("w"):
        s = target["w"] / 100 / size[0]
    elif target.get("h"):
        s = target["h"] / 100 / size[1]
    scaled_by = "catalog " + ("height" if (fit == "height" and target.get("h")) or not target.get("w") else "width") if s else "none (no catalog size)"
    if s is None:
        s = 0.5 / max(size)  # unknown size: 50 cm longest side, flagged
    v = v * s
    # Depth is the one axis a single photo does not show. It is NOT stretched to the catalog value (that would only
    # exaggerate a wrong shape); a large disagreement lowers the confidence and is reported.
    depth_fix = None
    final = (v.max(0) - v.min(0)) * 100  # cm
    deviation = {}
    for k, i in (("w", 0), ("h", 1), ("d", 2)):
        if target.get(k):
            deviation[k] = round((final[i] - target[k]) / target[k] * 100, 1)
    # A round product's catalog width can be its diameter; a square/rectangular one may be seen across its diagonal.
    # The reconstruction is not stretched to hide a mismatch — the deviation is reported instead.

    material = trimesh.visual.material.PBRMaterial(
        name="product",
        # Texture rows follow xatlas' v (0 = first row); trimesh flips v when writing glTF, so flip the image too.
        baseColorTexture=Image.fromarray((tex * 255).astype(np.uint8)).transpose(Image.FLIP_TOP_BOTTOM),
        metallicFactor=metalness,
        roughnessFactor=roughness,
        doubleSided=False,
    )
    out = trimesh.Trimesh(vertices=v, faces=faces, visual=trimesh.visual.TextureVisuals(uv=uvs, material=material), process=False)
    fill = footprint_fill(out)
    glb = out.export(file_type="glb")
    # Views for the report: the model's own input image (for identity comparison).
    buf = io.BytesIO()
    inp.save(buf, format="PNG")
    timings["total"] = round(time.time() - t0, 1)
    return {
        "glb": glb,
        "input_png": buf.getvalue(),
        "texture_png": _png(tex),
        "stats": {
            "vertices": int(len(v)),
            "faces": int(len(faces)),
            "raw_faces": int(raw_faces),
            "watertight": bool(out.is_watertight),
            "texture": f"{texture_size}x{texture_size} baseColor (baked from the reconstruction's colour field), UV by xatlas",
            "material": {"roughness": roughness, "metalness": metalness},
            "size_cm": {"w": round(float(final[0]), 1), "h": round(float(final[1]), 1), "d": round(float(final[2]), 1)},
            "catalog_cm": target,
            "scaled_by": scaled_by,
            "deviation_pct": deviation,
            "base_tilt_corrected_deg": round(tilt, 1),
            "footprint_fill": round(fill, 3),
            "depth_corrected": depth_fix,
            "mc_resolution": mc_resolution,
            "timings_s": timings,
            "device": device,
            "method": "TripoSR (stabilityai/TripoSR, MIT) single-image reconstruction; unseen sides inferred",
        },
    }


# ---------------------------------------------------------------------------------------------------------------
# Surface of revolution from the photo's silhouette (round products: lamps, columns, round pots, globes, cones).
# A single front photo of a rotationally symmetric object determines its whole shape: the radius at each height is
# half the silhouette width. Faster and far more faithful than a learned guess of the unseen depth for such objects.
# Used only when the product is described as round AND the silhouette passes a symmetry test.
# ---------------------------------------------------------------------------------------------------------------
def mask_gap(rgba_png: bytes) -> float:
    """Fraction of the cut-out's height with no product pixels: a horizontal gap means part of the product (e.g. a white
    base against a white wall) was lost by segmentation, so any mesh built from it would be broken in two."""
    a = np.asarray(Image.open(io.BytesIO(rgba_png)).convert("RGBA"))[..., 3] > 127
    ys = np.nonzero(a.any(axis=1))[0]
    if len(ys) == 0:
        return 1.0
    rows = a[ys.min() : ys.max() + 1].sum(axis=1)
    return round(float(np.mean(rows < max(2, 0.02 * a.shape[1]))), 4)


def axisymmetry(rgba_png: bytes) -> dict[str, Any]:
    a = np.asarray(Image.open(io.BytesIO(rgba_png)).convert("RGBA"))[..., 3] > 127
    ys, xs = np.nonzero(a)
    if len(ys) < 400:
        return {"ok": False, "reason": "empty mask"}
    a = a[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    H, W = a.shape
    rows = [np.nonzero(r)[0] for r in a]
    used = [(i, r[0], r[-1], len(r)) for i, r in enumerate(rows) if len(r)]
    centres = np.array([(l + r) / 2 for _, l, r, _ in used])
    cx = float(np.median(centres))
    centred = float(np.mean(np.abs(centres - cx) <= max(2.0, 0.035 * W)))
    solid = float(np.mean([n / (r - l + 1) >= 0.9 for _, l, r, n in used]))
    mirror = a[:, ::-1]
    iou = float((a & mirror).sum() / max(1, (a | mirror).sum()))
    gap = mask_gap(rgba_png)
    ok = centred >= 0.85 and solid >= 0.85 and iou >= 0.88 and gap <= 0.01
    return {"ok": ok, "centred_rows": round(centred, 3), "solid_rows": round(solid, 3), "mirror_iou": round(iou, 3), "gap": gap,
            "reason": None if ok else "silhouette has a gap (part of the product missing)" if gap > 0.01 else "silhouette is not rotationally symmetric"}


def revolve(rgba_png: bytes, *, dims_cm: dict[str, float | None] | None = None, segments: int = 96, max_rings: int = 220,
            roughness: float = 0.7, metalness: float = 0.0) -> dict[str, Any]:
    t0 = time.time()
    img = Image.open(io.BytesIO(rgba_png)).convert("RGBA")
    arr = np.asarray(img)
    al = arr[..., 3] > 127
    ys, xs = np.nonzero(al)
    y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    crop = arr[y0:y1, x0:x1]
    a = al[y0:y1, x0:x1]
    H, W = a.shape
    # Texture: the photo itself, with the background replaced by the nearest object colour (no grey edge bleed).
    from scipy import ndimage

    rgb = crop[..., :3].astype(np.float32) / 255
    _, (iy, ix) = ndimage.distance_transform_edt(~a, return_indices=True)
    rgb = rgb[iy, ix]
    # Radius profile (pixels) per row, around the median axis.
    widths = np.array([((np.nonzero(r)[0][-1] - np.nonzero(r)[0][0] + 1) / 2) if r.any() else 0.0 for r in a])
    centres = np.array([((np.nonzero(r)[0][-1] + np.nonzero(r)[0][0]) / 2) if r.any() else np.nan for r in a])
    cx = float(np.nanmedian(centres))
    widths = ndimage.median_filter(widths, size=3, mode="nearest")
    n = min(max_rings, H)
    rows = np.linspace(0, H - 1, n)
    radius = np.interp(rows, np.arange(H), widths)
    # Geometry in pixels: y up from the base, ring per row, seam duplicated for the texture.
    th = np.linspace(0, 2 * math.pi, segments + 1)
    yv = (H - 1 - rows)
    V, UV = [], []
    for k in range(n):
        r = radius[k]
        for t in th:
            V.append((r * math.sin(t), yv[k], r * math.cos(t)))
            # Front (cos ≥ 0) maps to the photo directly; the back reuses the mirrored front (stated as inferred).
            UV.append(((cx + r * math.sin(t)) / (W - 1), 1 - rows[k] / (H - 1)))
    F = []
    S = segments + 1
    for k in range(n - 1):
        for j in range(segments):
            a0, a1, b0, b1 = k * S + j, k * S + j + 1, (k + 1) * S + j, (k + 1) * S + j + 1
            # Rings go from top (k=0) to bottom; wind faces outward.
            F.append((a0, b0, a1))
            F.append((a1, b0, b1))
    for k, cap_up in ((0, True), (n - 1, False)):
        if radius[k] > 0.5:
            c = len(V)
            V.append((0.0, yv[k], 0.0))
            UV.append((cx / (W - 1), 1 - rows[k] / (H - 1)))
            for j in range(segments):
                i0, i1 = k * S + j, k * S + j + 1
                F.append((c, i0, i1) if cap_up else (c, i1, i0))
    V = np.array(V, dtype=np.float64)
    F = np.array(F, dtype=np.int64)
    UV = np.array(UV, dtype=np.float64)
    target = {k: (float(x) if x else None) for k, x in (dims_cm or {}).items()}
    s = (target["h"] / 100 / (H - 1)) if target.get("h") else ((target["w"] / 100 / W) if target.get("w") else 0.5 / max(H, W))
    scaled_by = "catalog height" if target.get("h") else ("catalog width" if target.get("w") else "none (no catalog size)")
    V = V * s
    material = trimesh.visual.material.PBRMaterial(
        name="product", baseColorTexture=Image.fromarray((rgb * 255).astype(np.uint8)), metallicFactor=metalness, roughnessFactor=roughness, doubleSided=False,
    )
    out = trimesh.Trimesh(vertices=V, faces=F, visual=trimesh.visual.TextureVisuals(uv=UV, material=material), process=False)
    trimesh.repair.fix_normals(out)
    final = (V.max(0) - V.min(0)) * 100
    deviation = {k: round((final[i] - target[k]) / target[k] * 100, 1) for k, i in (("w", 0), ("h", 1), ("d", 2)) if target.get(k)}
    sym = axisymmetry(rgba_png)
    return {
        "glb": out.export(file_type="glb"),
        "input_png": rgba_png,
        "texture_png": _png(rgb),
        "stats": {
            "vertices": int(len(V)), "faces": int(len(F)), "raw_faces": int(len(F)), "watertight": bool(out.is_watertight),
            "texture": f"{W}x{H} baseColor = the authentic product photo (cut-out); back half mirrored from the front",
            "material": {"roughness": roughness, "metalness": metalness},
            "size_cm": {"w": round(float(final[0]), 1), "h": round(float(final[1]), 1), "d": round(float(final[2]), 1)},
            "catalog_cm": target, "scaled_by": scaled_by, "deviation_pct": deviation, "base_tilt_corrected_deg": 0.0,
            "depth_corrected": None, "symmetry": sym, "rings": n, "segments": segments,
            "timings_s": {"total": round(time.time() - t0, 1)}, "device": "cpu",
            "method": "surface of revolution from the photo silhouette (product is round: depth = width by symmetry; back texture mirrored)",
        },
    }


def _png(rgb: np.ndarray) -> bytes:
    b = io.BytesIO()
    Image.fromarray((rgb * 255).astype(np.uint8)).save(b, format="PNG")
    return b.getvalue()


if __name__ == "__main__":  # python local-ai/reconstruct3d.py cutout.png out_dir [w h d]
    import json

    src, out_dir = sys.argv[1], sys.argv[2]
    dims = dict(zip(("w", "h", "d"), map(float, sys.argv[3:6]))) if len(sys.argv) >= 6 else None
    torch.set_num_threads(max(1, os.cpu_count() or 1))
    res = reconstruct(open(src, "rb").read(), models_dir=os.environ.get("LOCAL_AI_MODELS_DIR", ".data/models"), device="cuda" if torch.cuda.is_available() else "cpu", dims_cm=dims)
    os.makedirs(out_dir, exist_ok=True)
    open(os.path.join(out_dir, "mesh.glb"), "wb").write(res["glb"])
    open(os.path.join(out_dir, "input.png"), "wb").write(res["input_png"])
    open(os.path.join(out_dir, "texture.png"), "wb").write(res["texture_png"])
    json.dump(res["stats"], open(os.path.join(out_dir, "report.json"), "w"), indent=1)
    print(json.dumps(res["stats"], indent=1))
