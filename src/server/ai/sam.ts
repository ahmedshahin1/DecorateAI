/**
 * Segment Anything (ViT-B, local) driven by detector boxes ("Grounded-SAM").
 *
 * Box prompts are converted to several positive points spread through the box
 * (centre column + left/right of the middle) and negative points on other
 * detected objects. SAM returns 3 candidate masks; we keep the one whose outline
 * best matches the detector box (mask-box IoU), which is also a quality score.
 */
import { samModel, tf } from "./vision-models";
import type { Box } from "./detect";

export type SamMask = { mask: Uint8Array; width: number; height: number; boxIoU: number; samScore: number; bbox: Box | null };

const bboxOf = (m: Uint8Array, W: number, H: number, off = 0): Box | null => {
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (m[off + y * W + x]) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return x1 < 0 ? null : { xmin: x0, ymin: y0, xmax: x1, ymax: y1 };
};

export function boxIoU(a: Box, b: Box): number {
  const ix = Math.max(0, Math.min(a.xmax, b.xmax) - Math.max(a.xmin, b.xmin));
  const iy = Math.max(0, Math.min(a.ymax, b.ymax) - Math.max(a.ymin, b.ymin));
  const inter = ix * iy;
  const ua = (a.xmax - a.xmin) * (a.ymax - a.ymin) + (b.xmax - b.xmin) * (b.ymax - b.ymin) - inter;
  return ua > 0 ? inter / ua : 0;
}

/** Positive points inside a box: 3 on the centre column, 2 beside the middle (skips thin edges). */
export function promptPoints(b: Box, layout: "column" | "legged" = "column"): [number, number][] {
  const cx = (b.xmin + b.xmax) / 2, cy = (b.ymin + b.ymax) / 2, w = b.xmax - b.xmin, h = b.ymax - b.ymin;
  // Tables and chairs: the bottom centre of their box is often floor seen between the legs, so this layout
  // uses the top / seat band plus the two lower corners (where legs stand).
  if (layout === "legged") return [[cx, b.ymin + 0.12 * h], [b.xmin + 0.25 * w, b.ymin + 0.2 * h], [b.xmax - 0.25 * w, b.ymin + 0.2 * h], [b.xmin + 0.1 * w, b.ymax - 0.06 * h], [b.xmax - 0.1 * w, b.ymax - 0.06 * h]];
  return [[cx, b.ymin + 0.15 * h], [cx, cy], [cx, b.ymax - 0.12 * h], [b.xmin + 0.3 * w, cy], [b.xmax - 0.3 * w, cy]];
}

/** Negative points just below a floor-standing object (floor / rug), inside the image. */
export function floorPoints(b: Box, W: number, H: number): [number, number][] {
  const w = b.xmax - b.xmin, h = b.ymax - b.ymin, y = b.ymax + Math.max(4, 0.04 * h);
  if (y >= H - 1) return [];
  return ([[b.xmin + 0.15 * w, y], [(b.xmin + b.xmax) / 2, y], [b.xmax - 0.15 * w, y]] as [number, number][]).filter(([x]) => x > 0 && x < W - 1);
}

/**
 * Segments each target box in one photo (image embeddings computed once).
 * `negatives` are centres of other objects to exclude (sofa behind a side table…).
 */
export async function samSegment(image: Buffer, boxes: Box[], negatives: [number, number][] = [], opts: { legged?: boolean; floorBelow?: boolean } = {}): Promise<SamMask[]> {
  const t = await tf();
  const { model, processor } = await samModel();
  const raw = await t.RawImage.fromBlob(new Blob([new Uint8Array(image)]));
  const results: SamMask[] = [];
  let embeddings: Record<string, unknown> | null = null;
  for (const b of boxes) {
    const neg = [
      ...negatives.filter(([x, y]) => x < b.xmin || x > b.xmax || y < b.ymin || y > b.ymax).slice(0, 4),
      ...(opts.floorBelow ? floorPoints(b, raw.width, raw.height) : []),
    ];
    // Choose the candidate whose extent matches the detector box, penalising mask area that spills outside
    // the (slightly enlarged) box — floor, rug or a neighbouring object — plus SAM's own quality score.
    // Legged furniture tries two point layouts (the decoder is cheap; the image embedding is computed once).
    const ex = { xmin: b.xmin - (b.xmax - b.xmin) * 0.06, xmax: b.xmax + (b.xmax - b.xmin) * 0.06, ymin: b.ymin - (b.ymax - b.ymin) * 0.06, ymax: b.ymax + (b.ymax - b.ymin) * 0.06 };
    let best: { fit: number; mask: Uint8Array; W: number; H: number; bbox: Box | null; score: number } | null = null;
    for (const layout of opts.legged ? (["column", "legged"] as const) : (["column"] as const)) {
      const pos = promptPoints(b, layout);
      const inputs = await processor(raw, { input_points: [[[...pos, ...neg]]], input_labels: [[[...pos.map(() => 1), ...neg.map(() => 0)]]] });
      if (!embeddings) embeddings = await model.get_image_embeddings(inputs);
      const out = await model({ ...inputs, ...embeddings });
      const masks = await processor.post_process_masks(out.pred_masks, inputs.original_sizes, inputs.reshaped_input_sizes);
      const m = masks[0];
      const [, n, H, W] = m.dims as number[];
      const scores = out.iou_scores.data as Float32Array;
      const src = m.data as Uint8Array;
      for (let i = 0; i < n!; i++) {
        const off = i * W! * H!;
        const bb = bboxOf(src, W!, H!, off);
        let inside = 0, total = 0;
        for (let y = 0; y < H!; y += 2) for (let x = 0; x < W!; x += 2) if (src[off + y * W! + x]) {
          total++;
          if (x >= ex.xmin && x <= ex.xmax && y >= ex.ymin && y <= ex.ymax) inside++;
        }
        const spill = total ? 1 - inside / total : 1;
        const fit = bb ? boxIoU(bb, b) * (1 - spill) + 0.1 * Number(scores[i] ?? 0) : 0;
        if (!best || fit > best.fit) {
          const mask = new Uint8Array(W! * H!);
          for (let k = 0; k < W! * H!; k++) mask[k] = src[off + k] ? 255 : 0;
          best = { fit, mask, W: W!, H: H!, bbox: bb, score: Number(scores[i] ?? 0) };
        }
      }
    }
    results.push({ mask: best!.mask, width: best!.W, height: best!.H, boxIoU: best!.bbox ? boxIoU(best!.bbox, b) : 0, samScore: best!.score, bbox: best!.bbox });
  }
  return results;
}
