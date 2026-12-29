/**
 * GLB (one textured mesh, metres) → USDZ, the file format of AR on iPhone and iPad. Written here instead of on the phone, so
 * the exact file that opens in the visitor's room was measured and checked when the model was built.
 */
import { crc32 } from "node:zlib";
import { partsOf, type Glb } from "@/lib/glb";

const n = (x: number) => { const s = x.toFixed(6).replace(/\.?0+$/, ""); return s === "-0" ? "0" : s; };
const tuples = (a: ArrayLike<number>, k: number, map = (x: number, _c: number) => x) => { const out: string[] = []; for (let i = 0; i < a.length; i += k) out.push(`(${Array.from({ length: k }, (_, c) => n(map(a[i + c]!, c))).join(", ")})`); return out.join(", "); };

/** Uncompressed zip whose files start at multiples of 64 bytes: the packaging rule of USDZ. */
function pack(files: { name: string; data: Buffer }[]): Buffer {
  const out: Buffer[] = [], dir: Buffer[] = [];
  let at = 0;
  for (const f of files) {
    const name = Buffer.from(f.name), crc = crc32(f.data), extra = Buffer.alloc(4 + ((64 - ((at + 30 + name.length + 4) % 64)) % 64));
    extra.writeUInt16LE(0x1986, 0); extra.writeUInt16LE(extra.length - 4, 2);
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0); shared.writeUInt16LE(0x21, 8); shared.writeUInt32LE(crc, 10); shared.writeUInt32LE(f.data.length, 14); shared.writeUInt32LE(f.data.length, 18); shared.writeUInt16LE(name.length, 22);
    const local = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), shared, name, extra]); local.writeUInt16LE(extra.length, 28);
    const entry = Buffer.alloc(46); entry.write("PK\x01\x02", 0, "latin1"); entry.writeUInt16LE(20, 4); shared.copy(entry, 6); entry.writeUInt32LE(at, 42);
    dir.push(entry, name); out.push(local, f.data); at += local.length + f.data.length;
  }
  const d = Buffer.concat(dir), end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1"); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(d.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...out, d, end]);
}

/** `placement` "wall" carries no floor anchor: the phone then offers walls too. */
export function writeUsdz(g: Glb, o: { placement: "floor" | "table" | "wall" | "ceiling"; note: string }): Buffer {
  const m = partsOf(g), jpeg = m.mime === "image/jpeg", tex = `textures/surface.${jpeg ? "jpg" : "png"}`;
  const lo = [0, 1, 2].map((c) => m.bounds.min[c]!), hi = [0, 1, 2].map((c) => m.bounds.max[c]!), q = (s: string) => s.replace(/["\\\n]/g, " ");
  const anchor = o.placement === "wall" ? "" : `
    prepend apiSchemas = ["Preliminary_AnchoringAPI"]`, anchorProps = o.placement === "wall" ? "" : `
    uniform token preliminary:anchoring:type = "plane"
    uniform token preliminary:planeAnchoring:alignment = "horizontal"
`;
  const wrap = m.repeat ? "repeat" : "clamp";
  const usda = `#usda 1.0
(
    defaultPrim = "Product"
    metersPerUnit = 1
    upAxis = "Y"
    doc = "${q(o.note)}"
)

def Xform "Product" (
    kind = "component"${anchor}
)
{${anchorProps}
    def Mesh "Shape" (
        prepend apiSchemas = ["MaterialBindingAPI"]
    )
    {
        uniform token subdivisionScheme = "none"
        uniform bool doubleSided = 0
        float3[] extent = [(${lo.map(n).join(", ")}), (${hi.map(n).join(", ")})]
        int[] faceVertexCounts = [${new Array(m.indices.length / 3).fill(3).join(", ")}]
        int[] faceVertexIndices = [${m.indices.join(", ")}]
        point3f[] points = [${tuples(m.positions, 3)}]
        normal3f[] normals = [${tuples(m.normals, 3)}] (
            interpolation = "vertex"
        )
        texCoord2f[] primvars:st = [${tuples(m.uvs, 2, (x, c) => (c ? 1 - x : x))}] (
            interpolation = "vertex"
        )
        rel material:binding = </Product/Surface>
    }

    def Material "Surface"
    {
        token outputs:surface.connect = </Product/Surface/Shader.outputs:surface>

        def Shader "Shader"
        {
            uniform token info:id = "UsdPreviewSurface"
            color3f inputs:diffuseColor.connect = </Product/Surface/Photo.outputs:rgb>
            float inputs:roughness = ${n(m.roughness)}
            float inputs:metallic = ${n(m.metallic)}
            token outputs:surface
        }

        def Shader "Photo"
        {
            uniform token info:id = "UsdUVTexture"
            asset inputs:file = @${tex}@
            token inputs:sourceColorSpace = "sRGB"
            token inputs:wrapS = "${wrap}"
            token inputs:wrapT = "${wrap}"
            float2 inputs:st.connect = </Product/Surface/Place.outputs:result>
            float3 outputs:rgb
        }

        def Shader "Place"
        {
            uniform token info:id = "UsdPrimvarReader_float2"
            string inputs:varname = "st"
            float2 outputs:result
        }
    }
}
`;
  return pack([{ name: "model.usda", data: Buffer.from(usda) }, { name: tex, data: Buffer.from(m.image) }]);
}
