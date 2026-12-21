# Visual quality proof of concept

Goal: prove that a free model can place real SFD products (from `price-list-egp.csv`) into an
empty room photo realistically, before more app work. The founder must approve the images.

## Inputs
- One empty room photo (the founder supplies it; room photos are not stored in git).
- Five SFD products, listed in `products.json`. Download their photos from the CSV URLs.
- Three prompts: `prompt-A.txt`, `prompt-B.txt`, `prompt-C.txt` (same products, different layouts).
  Image 1 is the room; images 2 to 6 are the products in the order of `products.json`.

## Run (needs a free Hugging Face Read token as HF_TOKEN; anonymous quota is 2 GPU-min/day per IP)
```
pip install gradio_client pillow
python scripts/poc/run.py klein9 out/A-klein9.jpg scripts/poc/prompt-A.txt room.jpg 2.jpg 3.jpg 4.jpg 5.jpg 6.jpg
```
Models: `klein9`, `klein4`, `flux2dev`, `qwen2511` (multi-image), `dreamomni2` (two images only).
A free account gets about 5 GPU-minutes a day, so run one design per model first.

## Judge each output on
Product identity (shape, proportions, colour, material, details), room kept (door, window, walls,
ceiling, floor, camera), exact quantities (one of each), zero added objects, realistic scale,
grounding, perspective, light and shadows. Record the time per image.
Then build the comparison sheet: A original room, B product photos, C current collage, D AI result.
