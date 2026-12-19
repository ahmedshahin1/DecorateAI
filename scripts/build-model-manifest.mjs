/**
 * Builds local-ai/models-manifest.json — the exact model files the desktop app's setup wizard downloads:
 * pinned Hugging Face commit, path, size and SHA-256 for every file (LFS files: the hash Hugging Face
 * publishes; small text files: hashed here). The app refuses any file whose size or hash differs.
 *
 *   node scripts/build-model-manifest.mjs
 *
 * Run only when a model changes; the manifest is committed.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";

const HF = "https://huggingface.co";

// layout "hf"  = Python Hugging Face cache (models--org--name/snapshots/<commit>/<path>), read by local-ai/*.py
// layout "tjs" = transformers.js cache (transformers/<org>/<name>/<path>), read by src/server/ai/vision-models.ts
// layout "file" = one file at a fixed name in the models folder (src/server/ai/cutout.ts)
const PACKS = [
  {
    id: "core3d",
    name: "3-D product engine",
    required: true,
    purpose: "Cuts each product out of its photo, finds it in multi-product photos, measures the room's depth and rebuilds products that are not turned/box/panel shapes as 3-D meshes.",
    sources: [
      { repo: "stabilityai/TripoSR", license: "MIT", layout: "hf", files: ["config.yaml", "model.ckpt"] },
      { repo: "facebook/dino-vitb16", license: "Apache-2.0", layout: "hf", files: ["config.json"] },
      { repo: "onnx-community/BiRefNet-ONNX", license: "MIT", layout: "file", files: [["onnx/model.onnx", "birefnet_full.onnx"]] },
      // Lite cut-out model: used when the computer has too little free memory for the full one (≈7 GB peak on CPU).
      { repo: "onnx-community/BiRefNet_lite-ONNX", license: "MIT", layout: "file", files: [["onnx/model.onnx", "birefnet_lite.onnx"]] },
      { repo: "onnx-community/grounding-dino-tiny-ONNX", license: "Apache-2.0", layout: "tjs", files: ["config.json", "preprocessor_config.json", "tokenizer.json", "tokenizer_config.json", "onnx/model_quantized.onnx"] },
      { repo: "Xenova/sam-vit-base", license: "Apache-2.0", layout: "tjs", files: ["config.json", "preprocessor_config.json", "onnx/vision_encoder.onnx", "onnx/prompt_encoder_mask_decoder.onnx"] },
      { repo: "onnx-community/depth-anything-v2-small", license: "Apache-2.0", layout: "tjs", files: ["config.json", "preprocessor_config.json", "onnx/model_quantized.onnx"] },
    ],
  },
  {
    id: "refine2d",
    name: "Photo refinement (optional)",
    required: false,
    purpose: "Only for the explicitly chosen \"2D Preview\" mode: blends product photos into the room photo. Not used by 3-D renders.",
    sources: [
      {
        repo: "SimianLuo/LCM_Dreamshaper_v7",
        license: "MIT",
        layout: "hf",
        patterns: [/^[^/]+\.(json|txt)$/, /^unet\/.+\.safetensors$/, /^vae\/.+\.safetensors$/, /^text_encoder\/.+\.safetensors$/, /^tokenizer\//, /^scheduler\//, /^feature_extractor\//],
      },
      { repo: "lllyasviel/control_v11p_sd15_canny", license: "CreativeML OpenRAIL-M", layout: "hf", files: ["config.json", "diffusion_pytorch_model.fp16.safetensors"] },
      { repo: "lllyasviel/control_v11f1p_sd15_depth", license: "CreativeML OpenRAIL-M", layout: "hf", files: ["config.json", "diffusion_pytorch_model.fp16.safetensors"] },
    ],
  },
];

const json = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
};

async function tree(repo, rev) {
  const out = [];
  const walk = async (dir) => {
    for (const e of await json(`${HF}/api/models/${repo}/tree/${rev}${dir ? "/" + dir : ""}`)) {
      if (e.type === "directory") await walk(e.path);
      else out.push(e);
    }
  };
  await walk("");
  return out;
}

const manifest = { version: 1, generated: new Date().toISOString().slice(0, 10), packs: [] };
for (const pack of PACKS) {
  const files = [];
  for (const src of pack.sources) {
    const info = await json(`${HF}/api/models/${src.repo}/revision/main`);
    const rev = info.sha;
    const entries = await tree(src.repo, rev);
    const wanted = src.patterns
      ? entries.filter((e) => src.patterns.some((p) => p.test(e.path))).map((e) => [e.path, e.path])
      : src.files.map((f) => (Array.isArray(f) ? f : [f, f]));
    for (const [path, as] of wanted) {
      const e = entries.find((x) => x.path === path);
      if (!e) throw new Error(`${src.repo}@${rev}: ${path} not found`);
      let sha256 = e.lfs?.oid;
      if (!sha256) {
        const r = await fetch(`${HF}/${src.repo}/resolve/${rev}/${path}`);
        sha256 = createHash("sha256").update(Buffer.from(await r.arrayBuffer())).digest("hex");
      }
      const dest =
        src.layout === "hf" ? `models--${src.repo.replace("/", "--")}/snapshots/${rev}/${as}` : src.layout === "tjs" ? `transformers/${src.repo}/${as}` : as;
      files.push({ repo: src.repo, revision: rev, path, size: e.lfs?.size ?? e.size, sha256, dest, license: src.license, hfRef: src.layout === "hf" ? `models--${src.repo.replace("/", "--")}` : undefined });
      console.log(`${pack.id} ${src.repo} ${path} ${((e.lfs?.size ?? e.size) / 1e6).toFixed(1)} MB`);
    }
  }
  const { sources: _s, ...rest } = pack;
  manifest.packs.push({ ...rest, bytes: files.reduce((a, f) => a + f.size, 0), files });
}
writeFileSync("local-ai/models-manifest.json", JSON.stringify(manifest, null, 1) + "\n");
console.log(manifest.packs.map((p) => `${p.id}: ${(p.bytes / 1e9).toFixed(2)} GB, ${p.files.length} files`).join("\n"));
