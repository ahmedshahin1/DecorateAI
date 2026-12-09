"""Downloads the free local image models into .data/models (≈4.7 GB, one time)."""
import os

from huggingface_hub import snapshot_download

CACHE = os.environ.get("LOCAL_AI_MODELS_DIR", os.path.join(os.path.dirname(__file__), "..", ".data", "models"))

MODELS = [
    # ControlNet Canny v1.1 — keeps the room's walls/windows/doors (OpenRAIL licence)
    ("lllyasviel/control_v11p_sd15_canny", ["config.json", "diffusion_pytorch_model.fp16.safetensors"]),
    # ControlNet Depth v1.1 — keeps product/furniture shapes and room depth in masked refinement (OpenRAIL)
    ("lllyasviel/control_v11f1p_sd15_depth", ["config.json", "diffusion_pytorch_model.fp16.safetensors"]),
    # LCM Dreamshaper v7 — fast 4–6 step photorealistic model (MIT licence)
    ("SimianLuo/LCM_Dreamshaper_v7", ["*.json", "*.txt", "unet/*.safetensors", "vae/*.safetensors", "text_encoder/*.safetensors", "tokenizer/*", "scheduler/*", "feature_extractor/*"]),
]

for repo, patterns in MODELS:
    path = snapshot_download(repo, cache_dir=CACHE, allow_patterns=patterns)
    print("downloaded", repo, "->", path, flush=True)
