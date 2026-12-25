"""Visual PoC: send one room photo + SFD product photos to a free Hugging Face Space.

Usage: python run.py MODEL OUT.jpg PROMPT_FILE ROOM.jpg PRODUCT2.jpg ... PRODUCT6.jpg
MODEL: klein9 | klein4 | flux2dev | qwen2511 | dreamomni2
Reads HF_TOKEN from the environment (free account: 5 GPU-min/day). Never prints it.
Prints one JSON line: {"ok", "model", "s", "err"?}.
"""
import json, os, shutil, sys, time
from gradio_client import Client, handle_file

model, out, prompt_file = sys.argv[1], sys.argv[2], sys.argv[3]
imgs = sys.argv[4:]
prompt = open(prompt_file, encoding="utf-8").read().strip()
token = os.environ.get("HF_TOKEN") or None
SPACES = {
    "klein9": "black-forest-labs/FLUX.2-klein-9B",
    "klein4": "black-forest-labs/FLUX.2-klein-4B",
    "flux2dev": "black-forest-labs/FLUX.2-dev",
    "qwen2511": "Qwen/Qwen-Image-Edit-2511",
    "dreamomni2": "wcy1122/DreamOmni2-Edit",
}
seed = int(os.environ.get("SEED", "7"))
t0 = time.time()
try:
    c = Client(SPACES[model], token=token, verbose=False)
    refs = [{"image": handle_file(p), "caption": None} for p in imgs]
    if model == "flux2dev":
        r = c.predict(prompt, refs, seed, False, 1024, 768, 28, 4, False, api_name="/infer")
    elif model in ("klein9", "klein4"):
        r = c.predict(prompt, refs, "Distilled (4 steps)", seed, False, 1024, 768, 4, 1.0, False,
                      api_name="/generate" if model == "klein9" else "/infer")
    elif model == "qwen2511":
        r = c.predict(refs, prompt, seed, False, 4.0, 20, 768, 1024, False, api_name="/infer")
    else:  # dreamomni2 takes only two images
        r = c.predict(handle_file(imgs[0]), handle_file(imgs[1]), prompt, api_name="/process_request")
    res = r[0] if isinstance(r, (list, tuple)) else r
    if isinstance(res, list):
        res = res[0]
    if isinstance(res, dict):
        img = res.get("image", res)
        res = img.get("path") if isinstance(img, dict) else img
    shutil.copy(res, out)
    print(json.dumps({"ok": True, "model": model, "s": round(time.time() - t0, 1)}))
except Exception as e:  # report, never hide
    print(json.dumps({"ok": False, "model": model, "s": round(time.time() - t0, 1), "err": str(e)[:600]}))
