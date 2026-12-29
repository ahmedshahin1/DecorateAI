"""Opens every iPhone file with Pixar's own USD library (pip install usd-core) and compares it with products.json.
   python scripts/ar/check-usdz.py          exit code 1 when a file is wrong"""
import json, sys
from pathlib import Path
from pxr import Usd, UsdGeom, UsdShade, UsdValidation

context = UsdValidation.ValidationContext(UsdValidation.ValidationRegistry().GetOrLoadAllValidators())
root = Path(__file__).resolve().parents[2] / "public/view3d"; bad = 0
for p in json.loads((root / "products.json").read_text()):
    f = str(root / p["usdz"]); why = []
    st = Usd.Stage.Open(f)
    if UsdGeom.GetStageMetersPerUnit(st) != 1 or UsdGeom.GetStageUpAxis(st) != "Y": why.append("not metres / Y up")
    r = UsdGeom.BBoxCache(Usd.TimeCode.Default(), ["default"]).ComputeWorldBound(st.GetDefaultPrim()).ComputeAlignedRange()
    got = [r.GetSize()[i] * 100 for i in range(3)]; want = [p["size_cm"]["w"], p["size_cm"]["h"], p["size_cm"]["d"]]
    if any(abs(a / b - 1) > 0.003 for a, b in zip(got, want)) or abs(r.GetMin()[1]) > 1e-4: why.append(f"size {got} instead of {want}")
    mesh = next(x for x in st.Traverse() if x.IsA(UsdGeom.Mesh)); mat = UsdShade.MaterialBindingAPI(mesh).ComputeBoundMaterial()[0]
    tex = [s for s in Usd.PrimRange(mat.GetPrim()) if s.GetAttribute("inputs:file")]
    if not tex or not tex[0].GetAttribute("inputs:file").Get().resolvedPath: why.append("surface picture not found")
    if (p["placement"] == "wall") == bool(st.GetDefaultPrim().GetAttribute("preliminary:anchoring:type").Get()): why.append("anchor does not fit the placement")
    why += [f"{e.GetName()}: {e.GetMessage()}" for e in context.Validate(st)]
    bad += bool(why); print("FAIL" if why else "ok  ", p["id"], " × ".join(f"{x:.1f}" for x in got), "cm (w × h × d)", *why)
sys.exit(bool(bad))
