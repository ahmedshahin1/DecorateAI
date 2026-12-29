/**
 * Small reader/writer for the product 3-D files (GLB with one mesh, no transforms, as written by local-ai).
 * Used to export models for AR: true size in metres, standing on the floor, centred, with smooth surface normals.
 */
type Json = { [k: string]: unknown };
type Accessor = { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string; min?: number[]; max?: number[] };
type View = { buffer: number; byteOffset?: number; byteLength: number; target?: number };
type Gltf = Json & { accessors: Accessor[]; bufferViews: View[]; buffers: { byteLength: number }[]; meshes: { primitives: { attributes: Record<string, number>; indices: number }[] }[]; nodes: { matrix?: number[]; scale?: number[]; rotation?: number[]; translation?: number[] }[]; materials?: { doubleSided?: boolean }[] };
export type Glb = { json: Gltf; bin: Buffer };
export type Bounds = { min: [number, number, number]; max: [number, number, number]; size: [number, number, number]; triangles: number };

export function readGlb(file: Buffer): Glb {
  if (file.toString("ascii", 0, 4) !== "glTF" || file.readUInt32LE(4) !== 2) throw new Error("not a GLB 2.0 file");
  const n = file.readUInt32LE(12);
  const json = JSON.parse(file.toString("utf8", 20, 20 + n)) as Gltf;
  if (json.meshes.length !== 1 || json.meshes[0]!.primitives.length !== 1 || json.nodes.some((x) => x.matrix || x.scale || x.rotation || x.translation)) throw new Error("only files with one mesh and no transforms are supported");
  return { json, bin: Buffer.from(file.subarray(20 + n + 8, 20 + n + 8 + file.readUInt32LE(20 + n))) };
}
const floats = (g: Glb, i: number) => {
  const a = g.json.accessors[i]!, v = g.json.bufferViews[a.bufferView]!, at = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
  if (a.componentType !== 5126) throw new Error("unexpected number format");
  return new Float32Array(Uint8Array.from(g.bin.subarray(at, at + a.count * (a.type === "VEC3" ? 12 : 8))).buffer);
};
const indices = (g: Glb) => {
  const a = g.json.accessors[g.json.meshes[0]!.primitives[0]!.indices]!, v = g.json.bufferViews[a.bufferView]!, at = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const raw = Uint8Array.from(g.bin.subarray(at, at + a.count * (a.componentType === 5125 ? 4 : 2))).buffer;
  return a.componentType === 5125 ? new Uint32Array(raw) : Uint32Array.from(new Uint16Array(raw));
};
const boundsOf = (p: Float32Array, triangles: number): Bounds => {
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i++) { const c = i % 3; min[c] = Math.min(min[c]!, p[i]!); max[c] = Math.max(max[c]!, p[i]!); }
  return { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]], triangles };
};
/** Real bounds from the points themselves (not from the numbers written in the file header). */
export const measureGlb = (g: Glb) => boundsOf(floats(g, g.json.meshes[0]!.primitives[0]!.attributes.POSITION!), indices(g).length / 3);

/** Everything a one-mesh file holds: points, normals, texture places, triangles, picture and material. */
export function partsOf(g: Glb) {
  const prim = g.json.meshes[0]!.primitives[0]! as { attributes: Record<string, number>; indices: number; material?: number }, a = prim.attributes;
  if (a.NORMAL === undefined || a.TEXCOORD_0 === undefined) throw new Error("the model has no normals or no texture places");
  const j = g.json as unknown as { materials: { pbrMetallicRoughness?: { baseColorTexture?: { index: number }; metallicFactor?: number; roughnessFactor?: number } }[]; textures: { source: number; sampler?: number }[]; samplers?: { wrapS?: number }[]; images: { bufferView: number; mimeType: string }[]; bufferViews: View[] };
  const mat = j.materials[prim.material ?? 0]!.pbrMetallicRoughness ?? {}, t = j.textures[mat.baseColorTexture?.index ?? 0]!, im = j.images[t.source]!, v = j.bufferViews[im.bufferView]!, at = v.byteOffset ?? 0;
  const positions = floats(g, a.POSITION!), idx = indices(g);
  return { positions, normals: floats(g, a.NORMAL), uvs: floats(g, a.TEXCOORD_0), indices: idx, bounds: boundsOf(positions, idx.length / 3), image: g.bin.subarray(at, at + v.byteLength), mime: im.mimeType, roughness: mat.roughnessFactor ?? 1, metallic: mat.metallicFactor ?? 1, repeat: (j.samplers?.[t.sampler ?? 0]?.wrapS ?? 10497) !== 33071 };
}

/** The same model at exactly `size` metres (width x, height y, depth z), base on y = 0, centred, with smooth normals. */
export function fitGlb(g: Glb, size: [number, number, number], o: { /** the file already has exact normals */ keepNormals?: boolean; /** the back (not the middle) lies on z = 0, for pieces on a wall */ back?: boolean } = {}): Buffer {
  const prim = g.json.meshes[0]!.primitives[0]!, p = floats(g, prim.attributes.POSITION!), idx = indices(g), b = boundsOf(p, idx.length / 3);
  const f = size.map((s, c) => s / b.size[c]!), off = [(b.min[0] + b.max[0]) / 2, b.min[1], o.back ? b.min[2] : (b.min[2] + b.max[2]) / 2];
  for (let i = 0; i < p.length; i++) p[i] = (p[i]! - off[i % 3]!) * f[i % 3]!;
  if (o.keepNormals) return replaceGlb(g, p);
  // Normals: average of the faces around each point; points at the same place (texture seams) share one normal.
  const weld = new Map<string, number>(), id = new Uint32Array(p.length / 3);
  for (let i = 0; i < id.length; i++) { const k = `${Math.round(p[i * 3]! * 2e4)},${Math.round(p[i * 3 + 1]! * 2e4)},${Math.round(p[i * 3 + 2]! * 2e4)}`; if (!weld.has(k)) weld.set(k, weld.size); id[i] = weld.get(k)!; }
  const sum = new Float64Array(weld.size * 3);
  for (let t = 0; t < idx.length; t += 3) {
    const [a, q, c] = [idx[t]! * 3, idx[t + 1]! * 3, idx[t + 2]! * 3];
    const u = [0, 1, 2].map((k) => p[q + k]! - p[a + k]!), v = [0, 1, 2].map((k) => p[c + k]! - p[a + k]!);
    const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    for (const i of [idx[t]!, idx[t + 1]!, idx[t + 2]!]) for (let k = 0; k < 3; k++) sum[id[i]! * 3 + k]! += n[k]!;
  }
  const normals = new Float32Array(p.length);
  for (let i = 0; i < id.length; i++) { const at = id[i]! * 3, l = Math.hypot(sum[at]!, sum[at + 1]!, sum[at + 2]!) || 1; for (let k = 0; k < 3; k++) normals[i * 3 + k] = l === 1 && !sum[at] && !sum[at + 1] && !sum[at + 2] ? +(k === 1) : sum[at + k]! / l; }
  return replaceGlb(g, p, normals);
}
/** The file with other points (and normals). */
function replaceGlb(g: Glb, p: Float32Array, normals?: Float32Array<ArrayBuffer>): Buffer {
  const prim = g.json.meshes[0]!.primitives[0]!;
  const json = JSON.parse(JSON.stringify(g.json)) as Gltf, pos = json.accessors[prim.attributes.POSITION!]!, view = json.bufferViews[pos.bufferView]!;
  const pad = (b2: Buffer, fill: number) => Buffer.concat([b2, Buffer.alloc((4 - (b2.length % 4)) % 4, fill)]);
  const bin = pad(Buffer.from(g.bin), 0);
  Buffer.from(p.buffer).copy(bin, (view.byteOffset ?? 0) + (pos.byteOffset ?? 0));
  const nb = boundsOf(p, 0);
  pos.min = nb.min.map(Math.fround); pos.max = nb.max.map(Math.fround);
  let body = bin;
  if (normals) {
    json.bufferViews.push({ buffer: 0, byteOffset: bin.length, byteLength: normals.byteLength });
    json.accessors.push({ bufferView: json.bufferViews.length - 1, componentType: 5126, count: pos.count, type: "VEC3" });
    json.meshes[0]!.primitives[0]!.attributes.NORMAL = json.accessors.length - 1;
    body = Buffer.concat([bin, Buffer.from(normals.buffer)]);
  }
  json.buffers = [{ byteLength: body.length }];
  const text = pad(Buffer.from(JSON.stringify(json)), 0x20);
  const head = Buffer.alloc(20), mid = Buffer.alloc(8);
  head.write("glTF", 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + text.length + body.length, 8); head.writeUInt32LE(text.length, 12); head.write("JSON", 16);
  mid.writeUInt32LE(body.length, 0); mid.write("BIN\0", 4);
  return Buffer.concat([head, text, mid, body]);
}

/**
 * A round product made of one uniform material (terrazzo, concrete): the measured outline turned around its axis, with a
 * surface sample of the real product laid on at true scale. `profile` = [radius, height] in metres from the floor up.
 */
export function latheGlb(o: { name: string; profile: [number, number][]; texture: Buffer; textureMetres: number; roughness: number; segments?: number }): Buffer {
  const seg = o.segments ?? 96, pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [], T = o.textureMetres;
  const P = o.profile, top = P[P.length - 1]!, foot = P[0]!;
  const reach = 2 * Math.PI * Math.max(...P.map((q) => q[0])), turns = Math.max(1, Math.round(reach / T)); // whole repeats, so there is no seam
  let along = 0;
  P.forEach(([r, y], i) => {
    const a = P[Math.max(0, i - 1)]!, b = P[Math.min(P.length - 1, i + 1)]!, dr = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dr, dy) || 1;
    if (i) along += Math.hypot(r - P[i - 1]![0], y - P[i - 1]![1]);
    for (let s = 0; s <= seg; s++) { const t = (s / seg) * 2 * Math.PI, c = Math.cos(t), z = Math.sin(t); pos.push(r * c, y, r * z); nor.push((dy / l) * c, -dr / l, (dy / l) * z); uv.push((s / seg) * turns, -along / T); }
  });
  for (let i = 0; i < P.length - 1; i++) for (let s = 0; s < seg; s++) { const a = i * (seg + 1) + s, b = a + seg + 1; idx.push(a, b, a + 1, b, b + 1, a + 1); }
  for (const [[r, y], up] of [[top, 1], [foot, -1]] as const) {
    const c0 = pos.length / 3;
    pos.push(0, y, 0); nor.push(0, up, 0); uv.push(0, 0);
    for (let s = 0; s <= seg; s++) { const t = (s / seg) * 2 * Math.PI, x = r * Math.cos(t), z = r * Math.sin(t); pos.push(x, y, z); nor.push(0, up, 0); uv.push(x / T, z / T); }
    for (let s = 0; s < seg; s++) idx.push(c0, up > 0 ? c0 + s + 2 : c0 + s + 1, up > 0 ? c0 + s + 1 : c0 + s + 2);
  }
  return writeGlb({ name: o.name, pos, nor, uv, idx, texture: o.texture, roughness: o.roughness });
}
/** One textured mesh in metres → GLB 2.0. `repeat` = the surface picture repeats (false for a picture that holds several areas). */
export function writeGlb(o: { name: string; pos: number[]; nor: number[]; uv: number[]; idx: number[]; texture: Buffer; roughness: number; repeat?: boolean }): Buffer {
  const { pos, nor, uv, idx } = o, wrap = o.repeat === false ? 33071 : 10497;
  const pad = (b: Buffer, fill = 0) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4, fill)]);
  const parts = [Buffer.from(new Uint32Array(idx).buffer), Buffer.from(new Float32Array(pos).buffer), Buffer.from(new Float32Array(nor).buffer), Buffer.from(new Float32Array(uv).buffer), o.texture];
  let at = 0;
  const bufferViews = parts.map((b) => { const v = { buffer: 0, byteOffset: at, byteLength: b.length }; at += pad(b).length; return v; });
  const b = boundsOf(new Float32Array(pos), 0), count = pos.length / 3;
  const json = {
    asset: { version: "2.0", generator: "Decorate AI" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: o.name, mesh: 0 }],
    meshes: [{ name: o.name, primitives: [{ attributes: { POSITION: 1, NORMAL: 2, TEXCOORD_0: 3 }, indices: 0, mode: 4, material: 0 }] }],
    accessors: [{ bufferView: 0, componentType: 5125, count: idx.length, type: "SCALAR" }, { bufferView: 1, componentType: 5126, count, type: "VEC3", min: b.min.map(Math.fround), max: b.max.map(Math.fround) }, { bufferView: 2, componentType: 5126, count, type: "VEC3" }, { bufferView: 3, componentType: 5126, count, type: "VEC2" }],
    bufferViews, buffers: [{ byteLength: at }], images: [{ bufferView: 4, mimeType: "image/jpeg" }], samplers: [{ wrapS: wrap, wrapT: wrap, magFilter: 9729, minFilter: 9987 }], textures: [{ source: 0, sampler: 0 }],
    materials: [{ name: o.name, pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: o.roughness } }],
  };
  const text = pad(Buffer.from(JSON.stringify(json)), 0x20), body = Buffer.concat(parts.map((x) => pad(x)));
  const head = Buffer.alloc(20), mid = Buffer.alloc(8);
  head.write("glTF", 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + text.length + body.length, 8); head.writeUInt32LE(text.length, 12); head.write("JSON", 16);
  mid.writeUInt32LE(body.length, 0); mid.write("BIN\0", 4);
  return Buffer.concat([head, text, mid, body]);
}
/** Outline of a round model: largest radius at each height, from the floor up. */
export function outlineOf(g: Glb, steps = 48): [number, number][] {
  const p = floats(g, g.json.meshes[0]!.primitives[0]!.attributes.POSITION!), b = boundsOf(p, 0), h = b.size[1], cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2, r = new Array<number>(steps + 1).fill(0);
  for (let i = 0; i < p.length; i += 3) { const k = Math.round(((p[i + 1]! - b.min[1]) / h) * steps); r[k] = Math.max(r[k]!, Math.hypot(p[i]! - cx, p[i + 2]! - cz)); }
  return r.map((x, k) => [x, (k / steps) * h] as [number, number]).filter((q) => q[0] > 0);
}
