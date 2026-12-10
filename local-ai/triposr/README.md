# TripoSR (vendored)

Source: https://github.com/VAST-AI-Research/TripoSR at commit 107cefdc244c39106fa830359024f6a2f1c78871 (MIT, see LICENSE).
Weights: `stabilityai/TripoSR` (`model.ckpt`, MIT), downloaded by `pnpm ai:setup` into `.data/models`.

Changes for Decorate:
- `tsr/models/isosurface.py`: marching cubes from scikit-image (CPU) instead of torchmcubes (needs a CUDA/C++ build).
- `models/tokenizers/image.py`: DINO config read from the shared model cache (`TSR_CACHE_DIR`).
- `utils.py`: imageio and rembg imports optional (Decorate passes its own cut-outs).
- `bake_texture.py` removed (needs an OpenGL context); Decorate bakes the UV texture itself in `local-ai/reconstruct3d.py`.
