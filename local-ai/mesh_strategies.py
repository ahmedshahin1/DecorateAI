"""
Product-specific 3-D builders for SFD catalog products (no generative model; CPU, seconds).

Every builder takes ONE authentic product cut-out (RGBA PNG, from the asset library) plus the verified catalog size
and returns a GLB in metres (+Y up, front = +Z, origin at the centre of the base) and a report. The catalog size is a
construction constraint, not a post-hoc stretch: each builder places its geometry at the catalog W/H/D directly.

    probe(png)            silhouette analysis used by the strategy selector (symmetry, gaps, top ellipse, legs, quad)
    revolve(png, ...)     round products: radius profile per height; occlusion-aware half profile; real top texture
                          read from the visible top ellipse; hollow containers keep their opening; 180° sweep for
                          half-round wall sconces
    hull(png, ...)        box-like products (rectangular planters, cabinets, blocks): front silhouette × side
                          silhouette visual hull (side = front for square-plan pieces, else a straight prism), with
                          planter openings carved
    panel(png, ...)       thin wall pieces: perspective-rectified artwork on a thin slab of catalog face size
    slab_table(png, ...)  slab-and-leg tables photographed at three-quarter view: top + 4 legs, proportions measured
                          from the silhouette, surfaces textured with swatches cut from the photo
    repair(mesh)          floaters, degenerate/duplicate faces, normals, SMALL holes only (openings are kept)
    delight(rgb, mask)    removes low-frequency photographic shading from a texture (keeps the material's detail)

Each report states which parts are measured and which are assumed (status "approximate" upstream).
"""
from __future__ import annotations

import io
import math
import time
from typing import Any

import numpy as np
import trimesh
from PIL import Image
from scipy import ndimage


# ----------------------------------------------------------------------------------------------------------------
# Shared helpers
# ----------------------------------------------------------------------------------------------------------------
def load_cutout(png: bytes) -> tuple[np.ndarray, np.ndarray]:
    """Tight crop of the cut-out: rgb float [0,1] (background filled with the nearest product colour) and mask."""
    arr = np.asarray(Image.open(io.BytesIO(png)).convert("RGBA"))
    al = arr[..., 3] > 127
    al = ndimage.binary_opening(al, iterations=1) | (arr[..., 3] > 250)
    lab, n = ndimage.label(al)
    if n > 1:  # keep the main body plus pieces ≥ 3 % of it (a lamp's separate shade, a table's legs)
        sizes = ndimage.sum(al, lab, range(1, n + 1))
        keep = [i + 1 for i, s in enumerate(sizes) if s >= 0.03 * sizes.max()]
        al = np.isin(lab, keep)
    ys, xs = np.nonzero(al)
    if len(ys) < 200:
        raise ValueError("empty cut-out")
    crop = arr[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    a = al[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    rgb = crop[..., :3].astype(np.float32) / 255
    # Edge pixels of a cut-out carry the old background (a light halo): the 2-px rim and everything outside take the
    # colour of the nearest interior pixel, so texture lookups at the silhouette never pick up the halo.
    inner = ndimage.binary_erosion(a, iterations=2)
    if inner.sum() < 0.5 * a.sum():
        inner = a
    _, (iy, ix) = ndimage.distance_transform_edt(~inner, return_indices=True)
    return rgb[iy, ix], a


def delight(rgb: np.ndarray, a: np.ndarray, strength: float = 0.8) -> tuple[np.ndarray, dict[str, float]]:
    """
    Albedo estimate: divide out the low-frequency luminance field (studio gradients, lamp glow, contact shadow) measured
    inside the mask only (normalised convolution), keeping the material's own detail and mean colour. Partial
    (`strength`) so genuinely two-tone products are not flattened.
    """
    L = 0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]
    sigma = max(4.0, 0.12 * max(a.shape))
    m = a.astype(np.float32)
    num = ndimage.gaussian_filter(L * m, sigma)
    den = ndimage.gaussian_filter(m, sigma)
    low = num / np.maximum(den, 1e-4)
    med = float(np.median(L[a])) if a.any() else 0.5
    shade = np.clip(low / max(med, 1e-3), 0.55, 1.8) ** strength
    out = np.clip(rgb / shade[..., None], 0, 1)
    spread_before = float(np.std(low[a])) if a.any() else 0.0
    return out, {"shading_spread_removed": round(spread_before, 3), "strength": strength}


def _rows(a: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    H = a.shape[0]
    left = np.full(H, np.nan)
    right = np.full(H, np.nan)
    for i in range(H):
        nz = np.flatnonzero(a[i])
        if len(nz):
            left[i], right[i] = nz[0], nz[-1]
    return left, right


def _material(tex: np.ndarray, roughness: float, metalness: float, name: str) -> trimesh.visual.material.PBRMaterial:
    return trimesh.visual.material.PBRMaterial(
        name=name, baseColorTexture=Image.fromarray((np.clip(tex, 0, 1) * 255).astype(np.uint8)),
        metallicFactor=metalness, roughnessFactor=roughness, doubleSided=False,
    )


def _png(rgb: np.ndarray) -> bytes:
    b = io.BytesIO()
    Image.fromarray((np.clip(rgb, 0, 1) * 255).astype(np.uint8)).save(b, format="PNG")
    return b.getvalue()


def finish(parts: list[dict[str, Any]], *, target: dict[str, float | None], method: str, t0: float, extra: dict[str, Any], texture_png: bytes,
           input_png: bytes) -> dict[str, Any]:
    """parts: {V (cm), F, UV, tex, roughness, metalness, name}. Base-centre origin, metres, GLB + per-axis errors."""
    allv = np.concatenate([p["V"] for p in parts])
    lo, hi = allv.min(0), allv.max(0)
    shift = np.array([(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2])
    scene = trimesh.Scene()
    nv = nf = 0
    watertight = True
    meshes = []
    for p in parts:
        m = trimesh.Trimesh(vertices=(p["V"] - shift) / 100.0, faces=p["F"], process=False,
                            visual=trimesh.visual.TextureVisuals(uv=p["UV"], material=_material(p["tex"], p.get("roughness", 0.75), p.get("metalness", 0.0), p["name"])))
        if p.get("fix_normals", True):
            trimesh.repair.fix_normals(m)
        meshes.append(m)
        scene.add_geometry(m, node_name=p["name"], geom_name=p["name"])
        nv += len(m.vertices)
        nf += len(m.faces)
        watertight = watertight and m.is_watertight
    size = (hi - lo)
    errors: dict[str, Any] = {}
    deviation: dict[str, float] = {}
    for k, i in (("w", 0), ("h", 1), ("d", 2)):
        if target.get(k):
            e = float(size[i] - target[k])
            deviation[k] = round(e / target[k] * 100, 1)
            errors[k] = {"catalog_cm": target[k], "mesh_cm": round(float(size[i]), 1), "error_cm": round(e, 1), "error_pct": deviation[k]}
    stats = {
        "vertices": int(nv), "faces": int(nf), "raw_faces": int(nf), "watertight": bool(watertight),
        "size_cm": {"w": round(float(size[0]), 1), "h": round(float(size[1]), 1), "d": round(float(size[2]), 1)},
        "catalog_cm": target, "deviation_pct": deviation, "dimension_errors": errors,
        "material": {"roughness": parts[0].get("roughness", 0.75), "metalness": parts[0].get("metalness", 0.0)},
        "materials": [{"name": p["name"], "roughness": p.get("roughness", 0.75), "metalness": p.get("metalness", 0.0)} for p in parts],
        "parts": len(parts), "device": "cpu", "method": method, "base_tilt_corrected_deg": 0.0, "depth_corrected": None,
        "timings_s": {"total": round(time.time() - t0, 2)},
        **extra,
    }
    stats.setdefault("scaled_by", "catalog size used as construction constraint")
    return {"glb": scene.export(file_type="glb"), "input_png": input_png, "texture_png": texture_png, "stats": stats}


# ----------------------------------------------------------------------------------------------------------------
# Probe
# ----------------------------------------------------------------------------------------------------------------
def top_ellipse(a: np.ndarray, from_bottom: bool = False) -> float:
    """
    Rows (px) between the silhouette's top and the row where its width first reaches ~full width in the upper part:
    ≈ the semi-minor axis b of a visible top ellipse (round piece seen from above). 0 for eye-level photos and for
    shapes whose top is narrower (a globe) — then the profile is used as is.
    """
    m = a[::-1] if from_bottom else a
    H = m.shape[0]
    w = m.sum(1).astype(float)
    band = max(3, int(0.35 * H))
    wmax = w[:band].max()
    if wmax <= 0:
        return 0.0
    k = int(np.argmax(w[:band] >= 0.985 * wmax))
    # an ellipse widens quickly at first: width at k/4 must already be > 55 % of full (a cone / dome is slower)
    if k < 2 or w[max(0, k // 4)] < 0.55 * wmax:
        return 0.0
    # b/a of a visible top ellipse is sin(camera elevation): photos are taken below ~35° (b/a < 0.6). A globe or
    # dome seen from the side has b/a ≈ 1 — that is the product's own outline, not a rim.
    if k / max(1.0, wmax / 2) > 0.6:
        return 0.0
    return float(k)


def fit_ellipse_b(a: np.ndarray, k: float, from_bottom: bool = False, tol: float = 0.03) -> float:
    """Semi-minor axis of the half-ellipse that best follows the outline's end, or 0 when none fits within tol.
    top_ellipse() stops where the width reaches 98.5 % of full, which an exact ellipse does at 0.83·b — so the true b
    lies between k and ~1.3·k. The rows 1..k are fitted against each candidate b (RMS of the row half-widths vs the ellipse, relative to its semi-major axis)."""
    m = a[::-1] if from_bottom else a
    rows = np.flatnonzero(m.any(1))
    n = int(round(k))
    if not len(rows) or n < 3 or rows[0] + n >= m.shape[0]:
        return 0.0
    y0 = rows[0]
    hw = np.array([(nz[-1] - nz[0] + 1) / 2 if len(nz) else 0.0 for nz in (np.flatnonzero(m[y0 + t]) for t in range(1, n + 1))])
    ax = float(hw.max())
    if ax <= 0:
        return 0.0
    t = np.arange(1, n + 1, dtype=float)
    best_b, best = 0.0, float("inf")
    for b in np.linspace(k, 1.35 * k, 36):
        model = ax * np.sqrt(np.clip(1 - (1 - t / b) ** 2, 0, 1))
        e = float(np.sqrt(np.mean((hw - model) ** 2))) / ax
        if e < best:
            best_b, best = float(b), e
    return best_b if best <= tol else 0.0


def probe(png: bytes) -> dict[str, Any]:
    rgb, a = load_cutout(png)
    H, W = a.shape
    left, right = _rows(a)
    ok = ~np.isnan(left)
    centres = (left + right) / 2
    cx = float(np.nanmedian(centres))
    centred = float(np.mean(np.abs(centres[ok] - cx) <= max(2.0, 0.035 * W)))
    solid = float(np.mean([(a[i].sum() / max(1, right[i] - left[i] + 1)) >= 0.9 for i in np.flatnonzero(ok)]))
    mirror_iou = float((a & a[:, ::-1]).sum() / max(1, (a | a[:, ::-1]).sum()))
    empty = float(np.mean(a.sum(1) < max(2, 0.02 * W)))
    # half profiles about the axis estimated from the top 20 % of rows (rims are rarely occluded)
    top = slice(int(0.02 * H), max(int(0.02 * H) + 2, int(0.2 * H)))
    cx_top = float(np.nanmedian(centres[top]))
    rl, rr = cx_top - left, right - cx_top
    both = ok & (np.maximum(rl, rr) > 2)
    agree = float(np.mean(np.abs(rl[both] - rr[both]) <= 0.06 * np.maximum(rl[both], rr[both]))) if both.any() else 0.0
    # legs: rows in the lower half split into ≥ 2 runs separated by ≥ 3 % of the width
    def runs(row):
        nz = np.flatnonzero(row)
        if not len(nz):
            return 0
        return 1 + int(np.sum(np.diff(nz) > max(2, 0.03 * W)))
    nruns = np.array([runs(a[i]) for i in range(H)])
    lower = nruns[int(0.55 * H) :]
    legs = float(np.mean(lower >= 2)) if len(lower) else 0.0
    widest0 = int(np.argmax(a.sum(1)))
    split_row = -1
    for r in range(widest0 + 1, H - 5):
        if (nruns[r : r + 5] >= 2).all():
            split_row = r
            break
    # quad-ness: share of the mask's corner-point quad covered (flat rectangular artwork reads ~1)
    ys, xs = np.nonzero(a)
    s, d = xs + ys, xs - ys
    quad = np.array([[xs[np.argmin(s)], ys[np.argmin(s)]], [xs[np.argmax(d)], ys[np.argmax(d)]], [xs[np.argmax(s)], ys[np.argmax(s)]], [xs[np.argmin(d)], ys[np.argmin(d)]]], float)
    qx, qy = quad[:, 0], quad[:, 1]
    quad_area = 0.5 * abs(np.dot(qx, np.roll(qy, 1)) - np.dot(qy, np.roll(qx, 1)))
    # interior holes (white motifs of an artwork lost to the cut-out) do not make a rectangle less rectangular
    quad_fill = float(ndimage.binary_fill_holes(a).sum() / max(1.0, quad_area))
    # verticality of the outer edges (frontal box): share of rows whose edges stay within 3 % of the median edges
    vert = float(np.mean((np.abs(left[ok] - np.nanmedian(left)) < 0.03 * W) & (np.abs(right[ok] - np.nanmedian(right)) < 0.03 * W)))
    b_top = top_ellipse(a)
    widest = int(np.argmax(a.sum(1)))
    return {
        "W": W, "H": H, "aspect": round(H / W, 3), "fill": round(float(a.mean()), 3),
        "symmetry": {"centred_rows": round(centred, 3), "solid_rows": round(solid, 3), "mirror_iou": round(mirror_iou, 3), "half_profiles_agree": round(agree, 3)},
        "gap": round(empty, 4), "legs": round(legs, 3), "split_row": split_row, "widest_row": widest,
        "quad_fill": round(quad_fill, 3), "vertical_edges": round(vert, 3),
        "top_ellipse_px": b_top, "top_ellipse_ratio": round(b_top / max(1.0, (np.nanmax(right - left) + 1) / 2), 3),
    }


# ----------------------------------------------------------------------------------------------------------------
# Surface of revolution
# ----------------------------------------------------------------------------------------------------------------
def revolve(png: bytes, *, dims_cm: dict[str, float | None], side: str = "auto", sweep: int = 360, hollow: bool = False, scale_by: str = "height", bottom_hidden: bool = False, inner_depth_cm: float | None = None,
            segments: int = 96, max_rings: int = 200, roughness: float = 0.75, metalness: float = 0.0, delight_strength: float = 0.8) -> dict[str, Any]:
    """scale_by: "height" (the silhouette spans the catalog height) or "diameter" (the photo hides the bottom or top:
    the catalog diameter sets the scale and the hidden end is extended to the catalog height, reported as assumed).
    bottom_hidden: the reference analysis found the bottom occluded or cut (then even a curved lower edge — soil, a
    neighbour's outline — may be extended); otherwise only a straight cut-off bottom is."""
    t0 = time.time()
    rgb0, a = load_cutout(png)
    rgb, dl = delight(rgb0, a, delight_strength)
    H, W = a.shape
    left, right = _rows(a)
    ok = ~np.isnan(left)
    notes: list[str] = []
    # Visible top/bottom ellipse (photo taken from above): the true profile starts at the rim's centre line.
    b_top = top_ellipse(a)
    b_bot = top_ellipse(a, from_bottom=True)
    # A deep "ellipse" (> 12 % of the height) is trusted only when the outline really follows an ellipse: a ragged rim
    # (rough stone) also reads as one, and removing it would make the profile look truncated (then a non-existent
    # hidden bottom would be extended).
    # The fit also refines b (the 98.5 %-width row sits at 0.83·b of an exact ellipse).
    rough_rim = False
    if b_top > 0.12 * H:
        fitted = fit_ellipse_b(a, b_top)
        rough_rim = not fitted
        b_top = fitted if fitted <= 0.4 * H else 0.0
    if b_bot > 0.12 * H:
        b_bot = fit_ellipse_b(a, b_bot, from_bottom=True)
        b_bot = b_bot if b_bot <= 0.4 * H else 0.0
    if rough_rim and b_bot:
        # A rim too ragged to fit, but a clean base curve: the base gives the camera angle (b/a = sin e) and the rim's
        # depth follows from it — trimming only the base would leave the profile too short (a hidden bottom invented).
        hw = np.nan_to_num((right - left) / 2)
        r_base_px = float(hw[max(0, H - 1 - int(round(b_bot)))])
        sin_b = b_bot / max(1.0, r_base_px)
        if 0.1 < sin_b <= 0.6:
            b_top = float(hw[: max(2, H // 3)].max()) * sin_b
            notes.append(f"rim too ragged to fit — camera angle {math.degrees(math.asin(sin_b)):.0f}° from the base curve")
        else:
            b_bot = 0.0
    y_top, y_bot = int(round(b_top)), H - 1 - int(round(b_bot))
    # Axis from the upper rows (rims are rarely occluded); per-row radius from the cleaner side.
    centres = (left + right) / 2
    band = slice(max(y_top, int(0.02 * H)), max(y_top + 3, int(0.22 * H)))
    cx = float(np.nanmedian(centres[band])) if ok[band].any() else float(np.nanmedian(centres))
    rl, rr = cx - left, right - cx
    rl, rr = np.nan_to_num(rl), np.nan_to_num(rr)
    disagree = np.abs(rl - rr) > 0.06 * np.maximum(1, np.maximum(rl, rr))
    used_side = "both"
    # Parts of a piece photographed slightly off-axis (lean, lens) have drifting centres: when the rows agree about a
    # locally smoothed axis and the drift is small, the half-width per row is the radius — that is not occlusion.
    win = max(9, int(0.12 * H)) | 1
    cfill = np.where(ok, centres, np.nan)
    cfill = np.interp(np.arange(H), np.flatnonzero(ok), cfill[ok]) if ok.any() else np.full(H, cx)
    c_loc = ndimage.median_filter(cfill, size=win, mode="nearest")
    hw = np.nan_to_num((right - left) / 2)
    dis_loc = np.abs(cfill - c_loc) > np.maximum(2.0, 0.06 * hw)
    drift = float(c_loc[ok].max() - c_loc[ok].min()) if ok.any() else 0.0
    local_axis = side == "auto" and np.mean(disagree[ok]) > 0.12 and np.mean(dis_loc[ok]) <= 0.08 and drift <= 0.06 * float(np.nanmax(right - left) + 1)
    if local_axis:
        r = hw
        rl = rr = hw
        disagree = np.zeros(H, bool)
        notes.append(f"axis drifts {drift:.0f} px between parts (photo lean / perspective) — radius = half-width per row")
    elif side == "auto":
        if np.mean(disagree[ok]) > 0.12:
            # Occlusion (a neighbour in front) or a cut edge clips one side: the larger half is the product's own edge.
            r = np.maximum(rl, rr)
            used_side = "per-row larger half (one side occluded)"
            notes.append(f"{int(np.mean(disagree[ok]) * 100)}% of rows asymmetric — radius taken from the unoccluded side")
        else:
            r = (rl + rr) / 2
    elif side in ("left", "right"):
        r = rl if side == "left" else rr
        used_side = side
    else:
        r = (rl + rr) / 2
    r = ndimage.median_filter(np.clip(r, 0, None), size=5, mode="nearest")
    if used_side != "both":
        # per-row side switching leaves ridges: smooth gently (2 rows) — sharp design edges survive the median above
        r = ndimage.gaussian_filter1d(r, 4.0, mode="nearest")
    rows = np.linspace(y_top, y_bot, min(max_rings, y_bot - y_top + 1))
    radius = np.interp(rows, np.arange(H), r)
    hpx = max(1.0, y_bot - y_top)
    # Camera elevation from the rim ellipse (b/a = sin e): vertical lengths appear shortened by cos e. Without the
    # correction a piece photographed from above is rebuilt too squat (height-scaled: too wide).
    r_rim = float(radius[: max(2, len(radius) // 6)].max()) if len(radius) else 0.0
    sin_e = min(0.6, b_top / max(1.0, r_rim)) if b_top else 0.0
    cos_e = math.sqrt(1 - sin_e**2)
    target = {k: (float(v) if v else None) for k, v in dims_cm.items()}
    # Clearly elevated view of a piece with a catalog diameter AND height: the rim ellipse alone gives a noisy angle
    # (rough rims, perspective), and a missed bottom ellipse makes the side look taller. With both sizes known the angle
    # is solved from the whole outline (diameter → scale; outline height = H·cos e + (r_rim + r_base)·sin e) and kept
    # only when it agrees with the rim ellipse within 6°. The silhouette check still validates the result.
    if scale_by == "height" and sin_e > 0.1 and target.get("w") and target.get("h") and len(radius) > 8:
        s_d = target["w"] / (2 * float(radius.max()))
        r_base = float(np.median(radius[-max(3, len(radius) // 12):]))
        occ = np.flatnonzero(a.any(axis=1))
        h_out = float(occ[-1] - occ[0] + 1) * s_d
        es = np.radians(np.linspace(0.0, 45.0, 451))
        f = target["h"] * np.cos(es) + (r_rim + r_base) * s_d * np.sin(es)
        k = int(np.argmin(np.abs(f - h_out)))
        if abs(f[k] - h_out) < 0.02 * h_out and abs(math.degrees(es[k]) - math.degrees(math.asin(sin_e))) <= 6.0:
            sin_e, cos_e = float(np.sin(es[k])), float(np.cos(es[k]))
            b_top, b_bot = r_rim * sin_e, r_base * sin_e
            top_px = float(occ[0])
            y_top, y_bot = int(round(top_px + b_top)), int(round(top_px + h_out / s_d - 1 - b_bot))
            rows = np.linspace(y_top, y_bot, min(max_rings, y_bot - y_top + 1))
            radius = np.interp(rows, np.arange(H), r)
            hpx = max(1.0, y_bot - y_top)
            notes.append(f"camera angle {math.degrees(es[k]):.0f}° solved from the outline with the catalog diameter and height (rim ellipse agrees)")
    # Construction scale: height from the catalog; a catalog diameter is a check, not a stretch — unless the photo
    # hides one end, then the diameter is the scale and the hidden end continues the visible profile.
    extended_cm = 0.0
    if scale_by == "diameter" and target.get("w") and target.get("h"):
        s = target["w"] / (2 * radius.max())
        vis = hpx * s / cos_e
        if vis > target["h"] * 1.08:
            raise ValueError(f"visible part ({vis:.0f} cm) is taller than the catalog height ({target['h']:.0f} cm) at the catalog diameter")
        if vis < target["h"] * 0.98 and b_bot and not bottom_hidden:
            # A curved bottom edge is the base itself, seen from above: nothing is hidden, the photo simply disagrees
            # with the catalog proportions (extending it would invent a part of the product).
            raise ValueError(f"the base is visible in the photo (curved bottom edge) — visible height {vis:.0f} cm vs catalog {target['h']:.0f} cm: the photo's proportions disagree with the catalog size")
        if vis < target["h"] * 0.98:
            # extend the bottom with the trend of the lowest 12 % of the visible profile (clamped), texture = last row
            extra_px = (target["h"] - vis) / s * cos_e
            # continue straight down from the widest of the lowest quarter, easing to 92 % at the base (a pot's foot)
            r_ref = float(radius[int(0.75 * len(radius)) :].max())
            n_ext = max(2, int(len(rows) * extra_px / hpx))
            ext_rows = rows[-1] + np.linspace(0, extra_px, n_ext + 1)[1:]
            ext_r = r_ref * (1 - 0.08 * np.linspace(0, 1, n_ext) ** 2)
            radius = np.where(np.arange(len(radius)) >= int(0.75 * len(radius)), np.maximum(radius, r_ref * 0.97), radius)
            rows = np.concatenate([rows, ext_rows])
            radius = ndimage.gaussian_filter1d(np.concatenate([radius, ext_r]), 3.0, mode="nearest")
            y_bot = rows[-1]
            extended_cm = target["h"] - vis
            notes.append(f"bottom {extended_cm:.0f} cm hidden in the photo — scale from the catalog diameter, profile extended (assumed)")
    elif target.get("h"):
        s = target["h"] * cos_e / hpx
    elif target.get("w"):
        s = target["w"] / (2 * radius.max())
    else:
        s = 50.0 / hpx
    ys = (y_bot - rows) * s / cos_e  # cm, base at 0 (foreshortening removed)
    if sin_e > 0.05:
        notes.append(f"photo taken from {math.degrees(math.asin(sin_e)):.0f}° above (rim ellipse): heights corrected for foreshortening")
    rc = radius * s
    a_vis = ndimage.binary_dilation(a, iterations=3)  # edge tolerance for the "hidden side" test
    # Points the photo does not show at all (both sides hidden by a neighbour) take the colour of the nearest visible
    # pixel in the SAME row — a 2-D nearest fill would radiate streaks from the occluder's outline.
    inner = ndimage.binary_erosion(a, iterations=2)
    for i in range(H):
        xs_vis = np.flatnonzero(inner[i]) if inner[i].any() else np.flatnonzero(a[i])
        if len(xs_vis) and not a[i].all():
            miss = np.flatnonzero(~a[i])
            near = xs_vis[np.clip(np.searchsorted(xs_vis, miss), 0, len(xs_vis) - 1)]
            near2 = xs_vis[np.clip(np.searchsorted(xs_vis, miss) - 1, 0, len(xs_vis) - 1)]
            pick = np.where(np.abs(near - miss) <= np.abs(near2 - miss), near, near2)
            rgb[i, miss] = rgb[i, pick]
    # Lateral de-lighting: a turned piece has one colour all round, so the photo's left-to-right brightness profile
    # (key light on one side) is shading — measured over all rows against the normalised offset from the axis.
    lat = {}
    if sweep == 360:
        # per colour channel: a warm key on one side and cool fill on the other is a hue shift, not only brightness
        yy, xx = np.nonzero(a)
        cr = c_loc[yy] if local_axis else np.full(len(yy), cx)
        xn = np.clip((xx - cr) / np.maximum(1.0, r[yy]), -1, 1)
        bins = np.linspace(-1, 1, 22)
        idx = np.clip(np.digitize(xn, bins) - 1, 0, 20)
        rowmed = np.stack([np.array([np.median(rgb[i, :, c][a[i]]) if a[i].any() else 1.0 for i in range(H)]) for c in range(3)], 1)
        rel = rgb[yy, xx] / np.maximum(1e-3, rowmed[yy])
        prof = np.ones((21, 3))
        for b in range(21):
            sel = idx == b
            if sel.sum() > 20:
                prof[b] = np.median(rel[sel], 0)
        prof = ndimage.gaussian_filter1d(prof, 2.0, axis=0, mode="nearest")
        prof = prof / np.median(prof, 0)
        # hue correction bounded to ±10 % around the brightness correction (dark finishes would otherwise turn iridescent)
        lum = prof @ np.array([0.2126, 0.7152, 0.0722])
        prof = np.clip(prof, lum[:, None] * 0.9, lum[:, None] * 1.1)
        spread = float((prof.max(0) - prof.min(0)).max())
        if spread > 0.06:
            Y, X = np.mgrid[0:H, 0:W]
            crow = c_loc[:, None] if local_axis else cx
            xnf = np.clip((X - crow) / np.maximum(1.0, r[:, None]), -1, 1)
            centres_b = (bins[:-1] + bins[1:]) / 2
            corr = np.stack([np.interp(xnf, centres_b, prof[:, c]) for c in range(3)], -1)
            rgb = np.clip(rgb / np.clip(corr, 0.6, 1.6) ** 0.85, 0, 1)
            lat = {"lateral_shading_removed": round(spread, 3)}
    if sweep == 360:
        th = np.linspace(-math.pi, math.pi, segments + 1)
    else:  # half-round wall piece: front half only, flat back on z = 0
        th = np.linspace(-math.pi / 2, math.pi / 2, segments // 2 + 1)
    n, S = len(rows), len(th)
    col_low = np.where(a.any(0), H - 1 - np.argmax(a[::-1], 0), 0).astype(float)  # lowest outline row per column
    V = np.zeros((n * S, 3))
    UV = np.zeros((n * S, 2))
    for k in range(n):
        V[k * S : (k + 1) * S, 0] = rc[k] * np.sin(th)
        V[k * S : (k + 1) * S, 1] = ys[k]
        V[k * S : (k + 1) * S, 2] = rc[k] * np.cos(th)
        # front (|θ| ≤ 90°) projects straight onto the photo; the back reuses the mirrored front. In rows where one
        # side is hidden, that side mirrors the visible one; extended (hidden-end) rows reuse the lowest visible band.
        rk = min(rows[k], H - 1)
        if rows[k] > H - 1:
            band_lo = int(0.55 * (H - 1))
            rk = band_lo + (rows[k] - (H - 1)) % max(1, (H - 1) - band_lo)
        ri = int(round(rk))
        sn = np.sin(th)
        c_row = float(c_loc[ri]) if local_axis and 0 <= ri < H else cx
        x_nat = c_row + radius[k] * sn
        if used_side != "both" and 0 <= ri < H:
            # mirror only the points the photo does not show (occluded / cut side); everything visible is sampled
            # where it is — per-row side switching would band the texture with the photo's left-right light gradient
            xi = np.clip(np.round(x_nat).astype(int), 0, W - 1)
            xm = np.clip(np.round(2 * c_row - x_nat).astype(int), 0, W - 1)
            hidden = ~a_vis[ri, xi] & a[ri, xm]
            x_nat = np.where(hidden, 2 * c_row - x_nat, x_nat)
        u = x_nat / (W - 1)
        UV[k * S : (k + 1) * S, 0] = np.clip(u, 0, 1)
        # seen from above, a ring's front lies below its centre line by r·sin e·cos θ: sample it there, or the wall
        # takes the colours of the inside seen through the opening (the back mirrors the front)
        # (never past the outline's lowest pixel in that column: a missed base ellipse already puts those rows low)
        if sin_e > 0.05 and rows[k] <= H - 1:
            xc = np.clip(np.round(x_nat).astype(int), 0, W - 1)
            rv = np.clip(np.minimum(rk + radius[k] * sin_e * np.abs(np.cos(th)), col_low[xc]), rk, H - 1)
        else:
            rv = rk
        UV[k * S : (k + 1) * S, 1] = 1 - rv / (H - 1)
    F = []
    for k in range(n - 1):
        for j in range(S - 1):
            a0, a1, b0, b1 = k * S + j, k * S + j + 1, (k + 1) * S + j, (k + 1) * S + j + 1
            F += [(a0, b0, a1), (a1, b0, b1)]
    Vl, UVl = list(V), list(UV)

    def cap(k: int, up: bool, depth_rows: float = 0.0):
        """Disc at ring k. Texture: the visible top ellipse of the photo when there is one, else the rim row."""
        c = len(Vl)
        Vl.append((0.0, ys[k], 0.0))
        yc = min(rows[k], H - 1)
        UVl.append((cx / (W - 1), 1 - yc / (H - 1)))
        ring = []
        for j in range(S):
            x, z = V[k * S + j, 0], V[k * S + j, 2]
            ring.append(len(Vl))
            Vl.append((x, ys[k], z))
            ratio = (b_top if up else b_bot) / max(1.0, radius[k])
            yy = yc - (z / s) * ratio if up else yc + (z / s) * ratio
            UVl.append((np.clip((cx + x / s) / (W - 1), 0, 1), 1 - np.clip(yy, 0, H - 1) / (H - 1)))
        for j in range(S - 1):
            F.append((c, ring[j], ring[j + 1]) if up else (c, ring[j + 1], ring[j]))

    if hollow and sweep == 360 and radius[0] > 2:
        # Container: keep the opening. Wall thickness ~6 % of the rim radius (≥ 1.2 cm); inner wall to 80 % depth.
        wall = max(1.2, 0.06 * rc[0])
        depth = 0.8 * ys[0] if not inner_depth_cm else min(0.8 * ys[0], float(inner_depth_cm))
        inner_n = 24
        iy = np.linspace(ys[0], ys[0] - depth, inner_n)
        ir = np.clip(np.interp(iy, ys[::-1], rc[::-1]) - wall, 0.5, None)
        base = len(Vl)
        # inner surface UVs point at a darkened copy of the rim colour (stored in the texture's last column)
        for k in range(inner_n):
            for j in range(S):
                Vl.append((ir[k] * math.sin(th[j]), iy[k], ir[k] * math.cos(th[j])))
                UVl.append((0.999, 0.999))
        # rim annulus between outer ring 0 and inner ring 0
        for j in range(S - 1):
            F += [(j, j + 1, base + j), (j + 1, base + j + 1, base + j)]
        for k in range(inner_n - 1):
            for j in range(S - 1):
                a0, a1, b0, b1 = base + k * S + j, base + k * S + j + 1, base + (k + 1) * S + j, base + (k + 1) * S + j + 1
                F += [(a0, a1, b0), (a1, b1, b0)]
        c = len(Vl)
        Vl.append((0.0, iy[-1], 0.0))
        UVl.append((0.999, 0.999))
        last = base + (inner_n - 1) * S
        for j in range(S - 1):
            F.append((c, last + j, last + j + 1))  # inner floor faces up (into the opening)
        # Inside colour: what the photo shows through the opening (inside the rim ellipse), else a darkened rim.
        # (trimesh UVs have v = 0 at the image bottom, so (0.999, 0.999) is the image's top-right corner.)
        inside = np.zeros_like(a)
        if b_top >= 3:
            yy, xx = np.mgrid[0:H, 0:W]
            inside = (((xx - cx) / max(1.0, 0.85 * r_rim)) ** 2 + ((yy - y_top) / (0.85 * b_top)) ** 2 <= 1) & a
        if inside.sum() >= 50:
            inner_rgb = np.median(rgb[inside], 0)
            notes.append("inside colour taken from the opening visible in the photo")
        else:
            inner_rgb = (rgb[max(0, y_top) : y_top + 3, int(cx)].mean(0) if y_top + 3 < H else rgb[0, int(cx)]) * 0.35
        rgb = rgb.copy()
        rgb[:3, -3:] = inner_rgb
        notes.append(f"hollow container: opening kept (wall {wall:.1f} cm, inner depth {depth:.0f} cm — assumed)")
    else:
        if radius[0] > 0.5:
            cap(0, True)
    if radius[-1] > 0.5:
        cap(n - 1, False)
    if sweep != 360:
        # flat back (z = 0) between the two edges of every ring
        for k in range(n - 1):
            l0, r0, l1, r1 = k * S, k * S + S - 1, (k + 1) * S, (k + 1) * S + S - 1
            F += [(l0, r0, l1), (r0, r1, l1)]
    Vn = np.array(Vl, float)
    Fn = np.array(F, np.int64)
    UVn = np.array(UVl, float)
    elev = math.degrees(math.asin(min(0.95, b_top / max(1.0, radius[: max(2, n // 6)].max())))) if b_top else 0.0
    extra = {
        "symmetry": probe(png)["symmetry"], "profile_side": used_side, "rings": int(n), "segments": int(S),
        "top_ellipse_px": round(b_top, 1), "photo_elevation_deg": round(elev, 1), "view": {"azimuth": 0, "elevation": round(elev, 1)},
        "texture": f"{W}x{H} baseColor = the authentic product photo, de-lit (low-frequency shading removed); back half mirrored; top cap from the photo's visible top" + (" ellipse" if b_top else " rim"),
        "delight": {**dl, **lat}, "notes": notes, "hollow": bool(hollow and sweep == 360), "sweep_deg": sweep,
        "assumed": ["back half mirrored from the front (rotational symmetry)"] + (["wall thickness and inner depth of the opening"] if hollow else [])
                   + ([f"hidden bottom {extended_cm:.0f} cm extended from the visible profile"] if extended_cm else []),
        "scale_by": scale_by, "extended_cm": round(extended_cm, 1),
    }
    method = ("surface of revolution" if sweep == 360 else "half-round shell (180° revolution, flat back)") + " from the photo silhouette, catalog height as construction scale"
    return finish([{"V": Vn, "F": Fn, "UV": UVn, "tex": rgb, "roughness": roughness, "metalness": metalness, "name": "product", "fix_normals": False}],
                  target=target, method=method, t0=t0, extra=extra, texture_png=_png(rgb), input_png=png)


# ----------------------------------------------------------------------------------------------------------------
# Visual hull (box-like pieces)
# ----------------------------------------------------------------------------------------------------------------
def _triplanar_uv(V: np.ndarray, F: np.ndarray, size: tuple[float, float, float], edge_cols: tuple[float, float], top_row: float, fourfold: bool):
    """Unshared vertices, UV per face from its dominant axis (front/back: photo; sides: photo again if fourfold else
    the photo's edge column stretched; top/bottom: the photo's top/bottom strip)."""
    Wc, Hc, Dc = size
    tri = V[F]  # (nf, 3, 3)
    nrm = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    ax = np.argmax(np.abs(nrm), axis=1)
    sgn = np.sign(nrm[np.arange(len(F)), ax])
    Vu = tri.reshape(-1, 3)
    Fu = np.arange(len(Vu)).reshape(-1, 3)
    UV = np.zeros((len(Vu), 2))
    x, y, z = Vu[:, 0] / Wc + 0.5, Vu[:, 1] / Hc, Vu[:, 2] / Dc + 0.5
    axr = np.repeat(ax, 3)
    sgr = np.repeat(sgn, 3)
    front = axr == 2
    UV[front, 0] = np.where(sgr[front] > 0, x[front], 1 - x[front])
    UV[front, 1] = y[front]
    side = axr == 0
    if fourfold:
        UV[side, 0] = np.where(sgr[side] > 0, 1 - z[side], z[side])
    else:
        UV[side, 0] = np.where(sgr[side] > 0, edge_cols[1], edge_cols[0])
    UV[side, 1] = y[side]
    topb = axr == 1
    UV[topb, 0] = x[topb]
    UV[topb, 1] = np.where(sgr[topb] > 0, top_row, 0.02)
    UV = np.clip(UV, 0, 1)
    # weld corners that share a position and a UV (same projection): ~6× fewer vertices, seams kept
    key = np.round(np.hstack([Vu * 1000, UV * 1e5])).astype(np.int64)
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    return Vu[first], inv.reshape(-1)[Fu], UV[first]


def hull(png: bytes, *, dims_cm: dict[str, float | None], depth_cm: float, fourfold: bool, opening: bool = False, fill_holes: bool = False, res: int = 120,
         roughness: float = 0.8, metalness: float = 0.0) -> dict[str, Any]:
    from skimage import measure
    from skimage.transform import resize

    t0 = time.time()
    rgb0, a = load_cutout(png)
    rgb, dl = delight(rgb0, a, 0.7)
    H, W = a.shape
    target = {k: (float(v) if v else None) for k, v in dims_cm.items()}
    Hc = target.get("h") or 50.0
    Wc = target.get("w") or Hc * W / H
    Dc = depth_cm
    ny = res
    nx = max(8, int(round(res * Wc / Hc)))
    nz = max(4, int(round(res * Dc / Hc)))
    front = resize(a.astype(float), (ny, nx), order=1, anti_aliasing=True) > 0.5
    if fill_holes:
        # a wall piece is one solid plate: light motifs or a bright mirror glass dropped by the cut-out are not holes
        front = ndimage.binary_fill_holes(front)
    # Side silhouette: unknown from a front photo — a straight prism (each row as deep as the catalog depth). A
    # square-plan piece (fourfold) reuses the front view as the side texture only; its outline is not copied, so a
    # one-sided step in the front never turns into an overhang on every side.
    side = np.repeat(front.any(1, keepdims=True), nz, axis=1)
    vol = front[:, :, None] & side[:, None, :]
    notes = []
    if opening:
        # planter: open top, walls ~5 % of the smaller side (≥ 2 voxels), inner depth 75 % of the height
        wall = max(2, int(round(0.05 * min(nx, nz))))
        depth = int(0.75 * ny)
        topmost = int(np.argmax(vol.any((1, 2))))
        mouth = ndimage.binary_erosion(vol[topmost + 2], iterations=wall)
        for yy in range(topmost, min(ny - wall, topmost + depth)):
            # each layer keeps its own wall: the cavity never cuts through a narrower lower section
            vol[yy] &= ~(mouth & ndimage.binary_erosion(vol[yy], iterations=wall))
        notes.append(f"planter opening carved (wall ≈ {wall / res * Hc:.1f} cm, depth {0.75 * Hc:.0f} cm — assumed)")
    pad = np.pad(vol[::-1].astype(np.float32), 2)  # image rows go down; y up
    pad = ndimage.gaussian_filter(pad, 0.7)
    # step 2: ~1.2 cm facets at furniture size — the silhouette is a prism, detail lives in the photo texture
    verts, faces, _, _ = measure.marching_cubes(pad, 0.5, step_size=2)
    # (y, x, z) voxel → cm
    V = np.stack([(verts[:, 1] - 2) / nx * Wc - Wc / 2, (verts[:, 0] - 2) / ny * Hc, (verts[:, 2] - 2) / nz * Dc - Dc / 2], 1)
    F = faces[:, [0, 2, 1]].astype(np.int64)
    m = trimesh.Trimesh(V, F, process=True)
    trimesh.smoothing.filter_taubin(m, lamb=0.5, nu=-0.53, iterations=6)
    trimesh.repair.fix_normals(m)  # closed surface: outward winding is well defined here (not after unsharing)
    if m.volume < 0:
        m.invert()
    V, F = m.vertices, m.faces
    # Texture: the photo crop; side columns 2 % in from each edge; top strip from the photo's top rows
    Vu, Fu, UV = _triplanar_uv(V, F, (Wc, Hc, Dc), (0.02, 0.98), 0.985, fourfold)
    if opening:
        rim = np.median(rgb[: max(2, H // 40)][a[: max(2, H // 40)]], axis=0) if a[: max(2, H // 40)].any() else rgb[0, W // 2]
        rgb = rgb.copy()
        rgb[:3, :] = rim * 0.4  # top strip used by upward faces inside the opening reads as shadowed soil-free interior
    extra = {
        "texture": f"{W}x{H} baseColor = authentic product photo (de-lit), projected per face (front/back{', sides' if fourfold else ''}); "
                   + ("sides reuse the front view (square plan)" if fourfold else "sides = the photo's edge colour"),
        "delight": dl, "notes": notes, "view": {"azimuth": 0, "elevation": 0},
        "assumed": ["straight prism in depth (side outline not photographed)"] + (["side faces textured like the front (square-plan piece, W = L)"] if fourfold else []) + (["opening wall thickness and depth"] if opening else []),
        "voxels": [int(nx), int(ny), int(nz)],
    }
    return finish([{"V": Vu, "F": Fu, "UV": UV, "tex": rgb, "roughness": roughness, "metalness": metalness, "name": "product", "fix_normals": False}],
                  target={**target, "d": target.get("d")}, method="front-silhouette prism (visual hull), catalog W×H×D as construction size",
                  t0=t0, extra=extra, texture_png=_png(rgb), input_png=png)


# ----------------------------------------------------------------------------------------------------------------
# Thin wall panel
# ----------------------------------------------------------------------------------------------------------------
def _box(x0, x1, y0, y1, z0, z1):
    V = np.array([[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], float)
    F = np.array([[4, 5, 6], [4, 6, 7], [1, 0, 3], [1, 3, 2], [0, 4, 7], [0, 7, 3], [5, 1, 2], [5, 2, 6], [3, 7, 6], [3, 6, 2], [0, 1, 5], [0, 5, 4]])
    return V, F


def panel(png: bytes, *, dims_cm: dict[str, float | None], thickness_cm: float = 3.0, roughness: float = 0.85) -> dict[str, Any]:
    from skimage.transform import ProjectiveTransform, warp

    t0 = time.time()
    arr = np.asarray(Image.open(io.BytesIO(png)).convert("RGBA"))
    a = arr[..., 3] > 127
    ys, xs = np.nonzero(a)
    s, d = xs + ys, xs - ys
    tl = (xs[np.argmin(s)], ys[np.argmin(s)])
    tr = (xs[np.argmax(d)], ys[np.argmax(d)])
    br = (xs[np.argmax(s)], ys[np.argmax(s)])
    bl = (xs[np.argmin(d)], ys[np.argmin(d)])
    quad_w = (math.dist(tl, tr) + math.dist(bl, br)) / 2
    quad_h = (math.dist(tl, bl) + math.dist(tr, br)) / 2
    target = {k: (float(v) if v else None) for k, v in dims_cm.items()}
    face = sorted([v for v in (target.get("w"), target.get("h")) if v]) or [quad_w / 10, quad_h / 10]
    if len(face) == 1:
        face = [face[0], face[0] * min(quad_w, quad_h) / max(quad_w, quad_h)]
        face.sort()
    portrait = quad_h >= quad_w
    Wc, Hc = (face[0], face[1]) if portrait else (face[1], face[0])
    out_h = 1024
    out_w = int(round(out_h * Wc / Hc))
    t = ProjectiveTransform()
    t.estimate(np.array([[0, 0], [out_w - 1, 0], [out_w - 1, out_h - 1], [0, out_h - 1]], float), np.array([tl, tr, br, bl], float))
    rect = warp(arr[..., :3].astype(float) / 255, t, output_shape=(out_h, out_w), order=1)
    am = warp(a.astype(float), t, output_shape=(out_h, out_w), order=0) > 0.5
    rect, dl = delight(rect, am | True, 0.5)
    edge = np.median(np.concatenate([rect[:4].reshape(-1, 3), rect[-4:].reshape(-1, 3), rect[:, :4].reshape(-1, 3), rect[:, -4:].reshape(-1, 3)]), 0)
    tex = rect.copy()
    tex[-2:, -2:] = edge * 0.9
    V, F = _box(-Wc / 2, Wc / 2, 0, Hc, -thickness_cm / 2, thickness_cm / 2)
    tri = V[F]
    Vu = tri.reshape(-1, 3)
    Fu = np.arange(len(Vu)).reshape(-1, 3)
    UV = np.full((len(Vu), 2), 0.999)
    frontf = np.repeat(np.arange(len(F)) < 2, 3)
    UV[frontf, 0] = Vu[frontf, 0] / Wc + 0.5
    UV[frontf, 1] = Vu[frontf, 1] / Hc
    used = (1 - np.mean(am)) if am.size else 0
    extra = {
        "texture": f"{out_w}x{out_h} baseColor = the authentic artwork, perspective-rectified from the photo, lightly de-lit",
        "delight": dl, "view": {"azimuth": 0, "elevation": 0}, "orientation": "portrait" if portrait else "landscape",
        "rectification": {"corners_px": [list(map(int, c)) for c in (tl, tr, br, bl)], "uncovered_share": round(float(used), 3)},
        "assumed": [f"panel thickness {thickness_cm} cm (not in the catalog)"], "notes": [],
    }
    return finish([{"V": Vu, "F": Fu, "UV": UV, "tex": tex, "roughness": roughness, "metalness": 0.0, "name": "artwork", "fix_normals": False}],
                  target={"w": Wc, "h": Hc, "d": target.get("d")}, method="thin wall panel: rectified artwork on a slab of the catalog face size",
                  t0=t0, extra=extra, texture_png=_png(tex), input_png=png)


# ----------------------------------------------------------------------------------------------------------------
# Slab-and-leg table (three-quarter photo)
# ----------------------------------------------------------------------------------------------------------------
def _swatch(rgb: np.ndarray, a: np.ndarray, y0: int, y1: int, size: int = 256) -> np.ndarray:
    """A tileable material swatch: the largest fully-masked square inside rows y0..y1 (never stretched), mirrored
    into a 2×2 tile so it repeats without seams."""
    from skimage.transform import resize

    H, W = a.shape
    y0, y1 = max(0, y0), min(H, max(y0 + 6, y1))
    reg = a[y0:y1]
    L = rgb.mean(2)
    side = max(6, min(int(0.55 * (y1 - y0)), int(0.3 * W)))
    best = None
    # the most uniform fully-masked square in the band (no highlight-to-shadow gradient mirrored into an X)
    for yy in range(y0, max(y0 + 1, y1 - side + 1), max(1, side // 6)):
        for xx in range(0, max(1, W - side + 1), max(1, side // 6)):
            win = a[yy : yy + side, xx : xx + side]
            if win.mean() < 0.98:
                continue
            sd = float(L[yy : yy + side, xx : xx + side][win].std())
            if best is None or sd < best[3]:
                best = (yy, xx, side, sd)
    if best is None:
        cols = np.flatnonzero(reg.any(0))
        best = (y0, cols[0] if len(cols) else 0, min(y1 - y0, W), 0.0)
    yy, xx, sz, _ = best
    patch = resize(rgb[yy : yy + sz, xx : xx + sz], (size // 2, size // 2, 3), order=1, anti_aliasing=True)
    # colour anchored to the product's overall median colour (a patch from one face carries that face's light)
    med = np.median(rgb[a], 0)
    pm = np.median(patch.reshape(-1, 3), 0)
    patch = np.clip(patch * (1 + 0.8 * (med / np.maximum(pm, 1e-3) - 1)), 0, 1)
    return np.concatenate([np.concatenate([patch, patch[:, ::-1]], 1), np.concatenate([patch[::-1], patch[::-1, ::-1]], 1)], 0)


def slab_table(png: bytes, *, dims_cm: dict[str, float | None], roughness: float = 0.85) -> dict[str, Any]:
    t0 = time.time()
    rgb0, a = load_cutout(png)
    rgb, dl = delight(rgb0, a, 0.7)
    H, W = a.shape
    pr = probe(png)
    target = {k: (float(v) if v else None) for k, v in dims_cm.items()}
    Wc = target.get("w") or 100.0
    Dc = target.get("d") or Wc
    Hc = target.get("h") or 45.0
    widest = pr["widest_row"]
    split = pr["split_row"] if pr["split_row"] > widest else int(0.4 * H)
    span = max(1, H - 1 - widest)
    top_t = float(np.clip(Hc * (split - widest) / span, 0.08 * Hc, 0.45 * Hc))
    # leg width: median width of the outermost runs in the leg band, relative to the widest row (≈ the diagonal)
    band = a[split + int(0.1 * (H - split)) : H - int(0.1 * (H - split))]
    widths = []
    for row in band:
        nz = np.flatnonzero(row)
        if not len(nz):
            continue
        brk = np.flatnonzero(np.diff(nz) > 2)
        starts = np.r_[nz[0], nz[brk + 1]]
        ends = np.r_[nz[brk], nz[-1]]
        if len(starts) >= 2:
            widths += [ends[0] - starts[0] + 1, ends[-1] - starts[-1] + 1]
    widest_px = a[widest].sum()
    diag = math.hypot(Wc, Dc)
    leg = float(np.clip(np.median(widths) / max(1, widest_px) * diag / math.sqrt(2), 0.08 * min(Wc, Dc), 0.3 * min(Wc, Dc))) if widths else 0.15 * min(Wc, Dc)
    elev = math.degrees(math.asin(np.clip(widest / max(1.0, widest_px), 0, 0.95)))
    parts = []
    # one material: the swatch from the slab's front face (the evenly lit vertical band between the widest row and
    # the leg split); the top surface in the photo carries sky reflections, the legs carry shadow
    swatch_top = _swatch(rgb, a, widest + 1, max(widest + 6, split - 1), 256)
    swatch_leg = swatch_top
    pieces = [("top", (-Wc / 2, Wc / 2, Hc - top_t, Hc, -Dc / 2, Dc / 2), swatch_top)]
    for i, (sx, sz) in enumerate(((-1, -1), (1, -1), (1, 1), (-1, 1))):
        x0 = sx * (Wc / 2) - (leg if sx > 0 else 0)
        z0 = sz * (Dc / 2) - (leg if sz > 0 else 0)
        pieces.append((f"leg{i}", (x0, x0 + leg, 0, Hc - top_t, z0, z0 + leg), swatch_leg))
    Vs, Fs, UVs = [], [], []
    off = 0
    tex = np.concatenate([swatch_top, swatch_leg], 1)  # top swatch on the left half, legs on the right
    for name, (x0, x1, y0, y1, z0, z1), _ in pieces:
        V, F = _box(x0, x1, y0, y1, z0, z1)
        tri = V[F]
        Vu = tri.reshape(-1, 3)
        Fu = np.arange(len(Vu)).reshape(-1, 3) + off
        nrm = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
        ax = np.repeat(np.argmax(np.abs(nrm), 1), 3)
        tile = 40.0  # cm per swatch repeat
        u = np.where(ax == 0, Vu[:, 2], Vu[:, 0]) / tile
        v = np.where(ax == 1, Vu[:, 2], Vu[:, 1]) / tile
        u = (u - np.floor(u.min())) % 1.0
        v = (v - np.floor(v.min())) % 1.0
        half = 0.0 if name == "top" else 0.5
        UV = np.stack([half + np.clip(u, 0.01, 0.99) * 0.5, np.clip(v, 0.01, 0.99)], 1)
        Vs.append(Vu)
        Fs.append(Fu)
        UVs.append(UV)
        off += len(Vu)
    extra = {
        "texture": "two 256² swatches cut from the authentic photo (slab and legs, de-lit, mirror-tiled), box-projected",
        "delight": dl, "view": {"azimuth": 45, "elevation": round(elev, 1)},
        "measured": {"top_thickness_cm": round(top_t, 1), "leg_cm": round(leg, 1)},
        "assumed": ["legs flush with the corners", "square leg section", "parts read from a three-quarter view"], "notes": [],
    }
    return finish([{"V": np.concatenate(Vs), "F": np.concatenate(Fs), "UV": np.concatenate(UVs), "tex": tex, "roughness": roughness, "metalness": 0.0, "name": "product", "fix_normals": False}],
                  target=target, method="slab-and-leg table: top + 4 legs at the catalog W×D×H, slab and leg proportions measured from the photo",
                  t0=t0, extra=extra, texture_png=_png(tex), input_png=png)


def _lathe(rs: np.ndarray, ys: np.ndarray, *, seg: int = 64, cx: float = 0.0, cz: float = 0.0, tile_cm: float = 40.0):
    """Closed surface of revolution (cm): radius rs[i] at height ys[i] (ys ascending), capped at both ends."""
    n = len(rs)
    th = np.linspace(0, 2 * np.pi, seg + 1)
    X = cx + rs[:, None] * np.cos(th)[None]
    Z = cz + rs[:, None] * np.sin(th)[None]
    Y = np.repeat(ys[:, None], seg + 1, 1)
    V = np.stack([X, Y, Z], -1).reshape(-1, 3)
    circ = 2 * np.pi * max(1.0, float(rs.max()))
    U = np.repeat((th / (2 * np.pi) * circ / tile_cm)[None], n, 0).reshape(-1)
    Vv = np.repeat((ys / tile_cm)[:, None], seg + 1, 1).reshape(-1)
    F = []
    for i in range(n - 1):
        for j in range(seg):
            a, b = i * (seg + 1) + j, i * (seg + 1) + j + 1
            c, d = a + seg + 1, b + seg + 1
            F += [[a, c, b], [b, c, d]]
    # caps: a centre vertex at each end
    base = len(V)
    V = np.vstack([V, [[cx, ys[0], cz], [cx, ys[-1], cz]]])
    U = np.r_[U, 0.5, 0.5]
    Vv = np.r_[Vv, 0.5, 0.5]
    for j in range(seg):
        F += [[base, j, j + 1], [base + 1, (n - 1) * (seg + 1) + j + 1, (n - 1) * (seg + 1) + j]]
    UV = np.stack([U % 1.0, Vv % 1.0], 1)
    return V, np.array(F), np.clip(UV, 0.01, 0.99)


def _strut(p0, p1, r: float, seg: int = 20, tile_cm: float = 40.0):
    """Closed cylinder (cm) of radius r from point p0 to p1 (a table leg, possibly splayed)."""
    p0, p1 = np.asarray(p0, float), np.asarray(p1, float)
    L = float(np.linalg.norm(p1 - p0))
    V, F, UV = _lathe(np.array([r, r]), np.array([0.0, L]), seg=seg, tile_cm=tile_cm)
    ax = (p1 - p0) / max(L, 1e-6)
    up = np.array([0.0, 1.0, 0.0])
    v = np.cross(up, ax)
    c = float(np.dot(up, ax))
    if np.linalg.norm(v) > 1e-6:
        vx = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
        R = np.eye(3) + vx + vx @ vx * (1 / (1 + c))
        V = V @ R.T
    return V + p0, F, UV


def round_table(png: bytes, *, dims_cm: dict[str, float | None], roughness: float = 0.8, legs: str = "visible") -> dict[str, Any]:
    """
    Round table (coffee / side / dining) from one photo, built at the catalog diameter × height: a disc top whose
    thickness is measured from the photo, and below it either legs on a ring (count, ring radius, splay and section
    measured from the leg band) or a turned pedestal (profile measured row by row). The camera elevation comes from
    the visible top ellipse (b/a = sin elevation) and corrects every vertical measurement. The photo's projected
    proportions must agree with the catalog size (±12 %) — the build is refused otherwise.
    """
    t0 = time.time()
    rgb0, a = load_cutout(png)
    rgb, dl = delight(rgb0, a, 0.7)
    H, W = a.shape
    target = {k: (float(v) if v else None) for k, v in dims_cm.items()}
    Dc, Hc = target.get("w"), target.get("h")
    if not Dc or not Hc:
        raise ValueError("round table needs the catalog diameter and height")
    rows = a.sum(1).astype(float)
    ys_on = np.flatnonzero(rows > 0)
    y_top, y_bot = int(ys_on[0]), int(ys_on[-1])
    widest = int(np.argmax(rows))
    wpx = float(rows[widest])
    if widest > y_top + 0.6 * (y_bot - y_top):
        raise ValueError("the widest part is low in the photo — not a top-heavy round table")
    b = widest - y_top  # semi-minor axis of the visible top ellipse
    sin_e = float(np.clip(b / max(1.0, wpx / 2), 0.0, 0.85))
    elev = math.degrees(math.asin(sin_e))
    cos_e = math.cos(math.radians(elev))
    s = Dc / wpx  # cm per px (the widest row spans the diameter)
    # Projected height of the table: top ellipse (b) + vertical height × cos(e) + front half of the base ellipse.
    def runs(row):
        nz = np.flatnonzero(row)
        if not len(nz):
            return []
        brk = np.flatnonzero(np.diff(nz) > max(2, 0.02 * W))
        return list(zip(np.r_[nz[0], nz[brk + 1]], np.r_[nz[brk], nz[-1]]))
    # slab bottom: first row below the widest where the silhouette splits or narrows under 85 %
    slab_bot = None
    for r in range(widest + 1, y_bot):
        if len(runs(a[r])) >= 2 or rows[r] < 0.85 * wpx:
            slab_bot = r
            break
    if slab_bot is None:
        raise ValueError("no separate top and base in the silhouette")
    top_t = float(np.clip((slab_bot - widest) * s / max(cos_e, 0.3), 0.04 * Hc, 0.5 * Hc))
    band = range(slab_bot + int(0.08 * (y_bot - slab_bot)), y_bot - int(0.08 * (y_bot - slab_bot)))
    counts = [len(runs(a[r])) for r in band]
    n_vis = int(round(np.percentile(counts, 80))) if counts else 1  # lower rows hide the back legs
    notes: list[str] = []
    assumed: list[str] = []
    parts = []
    swatch_top = _swatch(rgb, a, widest + 1, max(widest + 6, slab_bot - 1), 256) if slab_bot - widest >= 4 else _swatch(rgb, a, y_top, widest, 256)
    leg_h = Hc - top_t
    # base ellipse: the base's front half adds rows below the true floor line (≈ base radius × sin e)
    if n_vis <= 1:
        # pedestal: radius per row (half-width), heights corrected by cos(e)
        rr = []
        for r in range(slab_bot, y_bot + 1):
            rs = runs(a[r])
            if rs:
                rr.append((r, (rs[-1][1] - rs[0][0] + 1) / 2 * s))
        rr = np.array(rr)
        base_r = float(rr[-max(1, len(rr) // 10):, 1].max())
        y_floor_px = y_bot - base_r / s * sin_e
        ys = (y_floor_px - rr[:, 0]) * s / max(cos_e, 0.3)
        keep = ys >= 0
        ys, rad = np.clip(ys[keep], 0, None), ndimage.median_filter(rr[keep, 1], size=5, mode="nearest")
        if len(ys) < 3:
            raise ValueError("pedestal profile too short in the photo")
        ys = ys / max(ys.max(), 1e-6) * leg_h  # the pedestal fills the catalog height under the top
        order = np.argsort(ys)
        V, F, UV = _lathe(rad[order], ys[order], seg=64)
        swatch_leg = _swatch(rgb, a, slab_bot + 1, y_bot, 256)
        parts.append({"V": V, "F": F, "UV": UV, "tex": swatch_leg, "roughness": roughness, "metalness": 0.0, "name": "base"})
        proj = (b + Hc * cos_e / s + base_r / s * sin_e,) * 2
        kind = "pedestal"
        assumed.append("pedestal turned (rotationally symmetric) from its front profile")
    else:
        # Legs behind the top's overhang are hidden: "visible" builds the legs the photo shows (≥ 3), "double" assumes
        # as many again behind them. The repair loop keeps whichever matches the photo better.
        n_legs = (n_vis if n_vis >= 3 else 4) if legs == "visible" else max(4, 2 * n_vis)
        if n_legs != n_vis:
            assumed.append(f"{n_legs} legs ({n_vis} visible in the photo)")
        mid = (y_top + y_bot) / 2
        cx = float(np.median([(rs[0][0] + rs[-1][1]) / 2 for r in band for rs in [runs(a[r])] if rs])) if counts else W / 2
        def ring(r):
            rs = runs(a[r])
            if len(rs) < 2:
                return None
            (l0, l1), (r0, r1) = rs[0], rs[-1]
            return ((r1 + r0) / 2 - (l1 + l0) / 2) / 2 * s, ((l1 - l0 + 1) + (r1 - r0 + 1)) / 2 * s
        # Lower rows show only the front legs (perspective): the ring is the widest leg spacing in the band; legs are
        # built vertical (stated as assumed).
        meas = [x for x in (ring(r) for r in band) if x]
        if not meas:
            raise ValueError("legs not measurable in the photo")
        leg_r = float(np.clip(np.median([x[1] for x in meas]) / 2, 0.01 * Dc, 0.12 * Dc))
        r_top = r_bot = float(min(np.percentile([x[0] for x in meas], 90), Dc / 2 - leg_r))
        assumed.append("vertical legs")
        Vs, Fs, UVs, off = [], [], [], 0
        for k in range(n_legs):
            ang = 2 * np.pi * k / n_legs + np.pi / n_legs
            d = np.array([np.cos(ang), 0, np.sin(ang)])
            V, F, UV = _strut(d * r_bot, d * r_top + np.array([0, leg_h, 0]), leg_r)
            V[:, 1] = np.clip(V[:, 1], 0.0, leg_h + 0.5 * top_t)  # flat feet on the floor, ends hidden in the top
            Vs.append(V)
            Fs.append(F + off)
            UVs.append(UV)
            off += len(V)
        swatch_leg = _swatch(rgb, a, slab_bot + 1, y_bot, 256)
        parts.append({"V": np.concatenate(Vs), "F": np.concatenate(Fs), "UV": np.concatenate(UVs), "tex": swatch_leg, "roughness": roughness, "metalness": 0.0, "name": "legs"})
        # the lowest foot lies between the ring's centre line and its front (leg angles unknown)
        proj = (b + Hc * cos_e / s, b + Hc * cos_e / s + r_bot / s * sin_e)
        kind = f"{n_legs} legs"
        assumed.append("round leg section")
    # top: its underside profile is measured row by row (widest row → slab bottom); the upper edge is hidden by the
    # top ellipse and kept square
    prof = []
    for r in range(widest, slab_bot + 1):
        rs = runs(a[r])
        if rs:
            prof.append((Hc - (r - widest) * s / max(cos_e, 0.3), min(Dc / 2, (rs[-1][1] - rs[0][0] + 1) / 2 * s)))
    prof = [(max(leg_h, y), rr) for y, rr in prof] + [(Hc, Dc / 2)]
    prof = sorted(prof)
    ty = np.array([p[0] for p in prof])
    tr = np.maximum.accumulate(np.array([p[1] for p in prof]))  # the profile widens upward to the rim
    ty[0] = leg_h
    V, F, UV = _lathe(tr, ty, seg=96)
    parts.insert(0, {"V": V, "F": F, "UV": UV, "tex": swatch_top, "roughness": roughness, "metalness": 0.0, "name": "top"})
    seen = y_bot - y_top + 1
    ratio = 1.0 if proj[0] <= seen <= proj[1] else seen / (proj[0] if seen < proj[0] else proj[1])
    if abs(ratio - 1) > 0.12:
        raise ValueError(f"the photo's proportions disagree with the catalog size (projected height {seen} px vs {proj[0]:.0f}–{proj[1]:.0f} px expected at {elev:.0f}° elevation)")
    notes.append(f"camera elevation {elev:.0f}° from the top ellipse; photo proportions agree with the catalog within {abs(ratio - 1) * 100:.0f}%")
    extra = {
        "texture": "two 256² swatches cut from the authentic photo (top and base, de-lit, mirror-tiled)",
        "delight": dl, "view": {"azimuth": 0, "elevation": round(elev, 1)},
        "measured": {"top_thickness_cm": round(top_t, 1), "base": kind, "elevation_deg": round(elev, 1)},
        "assumed": ["round top at the catalog diameter", *assumed], "notes": notes,
    }
    return finish(parts, target=target, method=f"round table: disc top + {kind} at the catalog diameter × height, proportions measured from the photo",
                  t0=t0, extra=extra, texture_png=_png(np.concatenate([swatch_top, swatch_leg], 1)), input_png=png)


# ----------------------------------------------------------------------------------------------------------------
# Mesh repair (image-to-3D output)
# ----------------------------------------------------------------------------------------------------------------
def repair(mesh: trimesh.Trimesh, *, max_hole_frac: float = 0.06) -> tuple[trimesh.Trimesh, dict[str, Any]]:
    """
    Floaters (pieces < 2 % of the faces), degenerate and duplicate faces, consistent outward normals, and holes whose
    boundary is short (< `max_hole_frac` of the bounding-box diagonal × π): those are reconstruction pinholes. Large
    boundaries are left open on purpose — a pot's mouth or a lamp's shade opening is product geometry.
    """
    rep: dict[str, Any] = {"faces_in": int(len(mesh.faces))}
    parts = mesh.split(only_watertight=False)
    if len(parts) > 1:
        total = sum(len(p.faces) for p in parts)
        keep = [p for p in parts if len(p.faces) >= 0.02 * total]
        rep["floaters_removed"] = len(parts) - len(keep)
        mesh = trimesh.util.concatenate(keep)
    else:
        rep["floaters_removed"] = 0
    nd = mesh.nondegenerate_faces()
    rep["degenerate_removed"] = int((~nd).sum())
    mesh.update_faces(nd)
    uq = mesh.unique_faces()
    rep["duplicate_removed"] = int(len(mesh.faces) - uq.sum())
    mesh.update_faces(uq)
    mesh.remove_unreferenced_vertices()
    mesh.merge_vertices()
    # boundary loops
    import networkx as nx

    edges = mesh.edges_sorted
    uniq, counts = np.unique(edges, axis=0, return_counts=True)
    boundary = uniq[counts == 1]
    rep["non_manifold_edges"] = int((counts > 2).sum())
    diag = float(np.linalg.norm(mesh.bounds[1] - mesh.bounds[0]))
    filled = kept = 0
    newf = []
    if len(boundary):
        g = nx.Graph()
        g.add_edges_from(map(tuple, boundary))
        for comp in nx.connected_components(g):
            sub = g.subgraph(comp)
            try:
                cyc = [u for u, _ in nx.find_cycle(sub)]
            except nx.NetworkXNoCycle:
                continue
            pts = mesh.vertices[cyc]
            per = float(np.linalg.norm(np.diff(np.vstack([pts, pts[:1]]), axis=0), axis=1).sum())
            if per < max_hole_frac * diag * math.pi and len(cyc) <= 400:
                c = len(mesh.vertices) + len(newf)
                newf.append((pts.mean(0), cyc))
                filled += 1
            else:
                kept += 1
    if newf:
        V = list(mesh.vertices)
        F = list(mesh.faces)
        for centre, cyc in newf:
            ci = len(V)
            V.append(centre)
            for i in range(len(cyc)):
                F.append((cyc[i], cyc[(i + 1) % len(cyc)], ci))
        mesh = trimesh.Trimesh(np.array(V), np.array(F), process=False)
    trimesh.repair.fix_normals(mesh)
    rep.update({"holes_filled": filled, "openings_kept": kept, "faces_out": int(len(mesh.faces)), "watertight_after": bool(mesh.is_watertight)})
    return mesh, rep
