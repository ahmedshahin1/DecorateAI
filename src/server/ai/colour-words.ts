import sharp from "sharp";
import { toLab } from "./verify-render";

/**
 * The colour of a plain product in one word, measured on its cut-out ("white", "olive green"); null for patterned pieces.
 * The AI model lets the colour of one product run into another (a black table → a white lamp with a black foot); naming each
 * product's own colour in the instruction keeps them apart. No single clear colour → null, and nothing is said.
 */
const PALE = ["white", "cream", "light grey", "beige", "taupe"], GREYS = ["dark", "neutral"];
type Family = "dark" | "neutral" | "warm" | "red" | "green" | "blue" | "purple";

function familyOf(L: number, a: number, b: number): Family {
  const c = Math.hypot(a, b), h = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
  if (L < 32 && c < 14) return "dark";
  if (c < 9) return "neutral";
  if (h >= 18 && h < 112) return "warm";
  if (h >= 112 && h < 190) return "green";
  if (h >= 190 && h < 300) return "blue";
  return h >= 300 && h < 340 ? "purple" : "red";
}

type Tone = { lit: number; c: number; h: number };
/** The name comes from the lit side (the shaded side of a cream pot is brown). */
function toneOf(px: [number, number, number][]): Tone & { half: number } {
  const at = (l: number[], q: number) => l.sort((x, y) => x - y)[Math.floor((l.length - 1) * q)]!;
  const lit = at(px.map((p) => p[0]), 0.75), half = at(px.map((p) => p[0]), 0.5), bright = px.filter((p) => p[0] >= half);
  const a = at(bright.map((p) => p[1]), 0.5), b = at(bright.map((p) => p[2]), 0.5), c = Math.hypot(a, b), h = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
  return { lit, half, c, h };
}
function nameOf(f: Family, px: [number, number, number][]): string {
  const { lit, half, c, h } = toneOf(px);
  switch (f) {
    case "dark": return lit < 26 ? "black" : "dark grey";
    case "neutral":
      // A pale warm tone is not white: a champagne-coloured disc called "white" was drawn pure white (hold-out test).
      if (c >= 5.5 && h >= 18 && h < 112) return half > 76 ? "cream" : half > 55 ? "beige" : "taupe";
      return lit > 84 ? "white" : lit > 62 ? "light grey" : lit > 40 ? "grey" : "dark grey";
    case "warm":
      if (h > 87 && c > 20 && lit < 64) return "olive green";
      if (c > 48 && lit > 62) return h < 70 ? "orange" : "yellow";
      if (h < 60 && c > 24 && lit < 74) return lit < 42 ? "dark red" : "terracotta";
      return lit > 80 ? "cream" : lit > 62 ? "beige" : lit > 40 ? "brown" : "dark brown";
    case "red": return lit > 68 ? "pink" : lit < 36 ? "dark red" : c > 32 ? "red" : "dusty pink";
    case "green": return c < 16 ? "sage green" : lit < 42 ? "dark green" : "green";
    case "blue": return h < 215 ? "teal" : lit > 72 ? "light blue" : lit < 36 ? "dark blue" : "blue";
    case "purple": return "purple";
  }
}

/** A closer word for the whole piece: a dull olive-beige stone frame called "brown" came back as brown wood (second hold-out test). */
function closer(word: string, { lit, c, h }: Tone): string {
  if (word === "light grey" && c >= 4 && h >= 118 && h < 190 && lit < 80) return "grey green";
  if (word === "beige" && h < 70 && c > 27) return "light orange";
  return word === "brown" && c < 22 && lit > 48 ? "taupe" : word;
}

export async function colourWord(cutout: Buffer): Promise<string | null> {
  const { data, info } = await sharp(cutout).resize(96, 96, { fit: "inside" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const all: Partial<Record<Family, [number, number, number][]>> = {};
  let n = 0;
  for (let i = 0; i < info.width * info.height; i++) {
    if (data[i * 4 + 3]! < 230) continue;
    n++;
    const lab = toLab(data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!);
    (all[familyOf(...lab)] ??= []).push(lab);
  }
  if (n < 80) return null;
  const top = (Object.entries(all) as [Family, [number, number, number][]][]).map(([f, px]) => ({ f, w: nameOf(f, px), px, s: px.length / n })).sort((x, y) => y.s - x.s);
  const plain = top[0]!;
  // Shine on a black piece is grey, the shaded side of a light one dark or brownish: still one colour. Any other colour, or a
  // large black and a large light part, is a pattern or two materials: the photo shows it better than a word.
  const same = (x: (typeof top)[number]) => x === plain || (PALE.includes(x.w) && PALE.includes(plain.w)) || (GREYS.includes(x.f) && GREYS.includes(plain.f) && x.s < 0.32);
  return top.filter(same).reduce((s, x) => s + x.s, 0) >= 0.88 ? closer(plain.w, toneOf(plain.px)) : null;
}
