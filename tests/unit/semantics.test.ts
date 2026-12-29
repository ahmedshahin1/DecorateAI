import { describe, expect, it } from "vitest";
import { assetVariant, fitsRoom, productSemantics } from "@/server/catalog/product-semantics";

describe("product semantics (real SFD catalog cases)", () => {
  it("uses the variant when it names a different object", () => {
    const s = productSemantics({ name: "Oliva Limestone Set", categoryRole: "wall_art", variantLabel: "Size: 1 Wall Sconce (W 20cm H 30cm)" });
    expect(s.role).toBe("wall_light");
    expect(s.mount).toBe("wall");
    expect(s.conflicts[0]).toMatch(/variant used/);
    expect(productSemantics({ name: "Basino bathroom set", categoryRole: "sink", variantLabel: "Bathroom Sets: Mirror Only ( L 80 cm × W 70 cm )" }).role).toBe("mirror");
  });
  it("keeps the category and knows a sink from a bowl, a pendant from a floor lamp", () => {
    const sink = productSemantics({ name: "Terrava Sink", categoryRole: "sink" });
    expect(sink.function).toMatch(/sink/);
    expect(fitsRoom(sink, "living_room").ok).toBe(false);
    expect(fitsRoom(sink, "bathroom").ok).toBe(true);
    expect(productSemantics({ name: "Azure Patina Vase", categoryRole: "decor" }).mount).toBe("surface");
    expect(productSemantics({ name: "Seashell Pendant", categoryRole: "pendant_light" }).mount).toBe("ceiling");
    expect(productSemantics({ name: "Torché Lamp", categoryRole: "floor_lamp" }).mount).toBe("floor");
    expect(productSemantics({ name: "Petra Artisan Basin", categoryRole: "fountain" }).conflicts).toHaveLength(0);
  });
  it("never places material samples", () => {
    const s = productSemantics({ name: "Terrazzo Samples", categoryRole: null, variantLabel: "Sample Finish: TBK-1" });
    expect(s.placeable).toBe(false);
    expect(fitsRoom(s, "living_room").ok).toBe(false);
  });
  it("flags a name that contradicts the category instead of guessing", () => {
    const s = productSemantics({ name: "Stone Wall Light", categoryRole: "planter" });
    expect(s.role).toBe("planter");
    expect(s.conflicts[0]).toMatch(/category kept/);
  });
});

describe("products sold as a set and piece by piece", () => {
  const of = (name: string, categoryRole: string, variantLabel: string) => { const s = productSemantics({ name, categoryRole, variantLabel }); return { role: s.role, pieces: s.pieces, ...assetVariant(s, name) }; };
  it("a single piece is its own product with its own photo", () => {
    expect(of("Terrava Sink", "sink", "Bathroom Sets: Mirror Only")).toEqual({ role: "mirror", pieces: 1, variantKey: "single:mirror", isSet: false });
    expect(of("Terrava Sink", "sink", "Bathroom Sets: Sink Only ( D 45 cm )")).toEqual({ role: "sink", pieces: 1, variantKey: "single:sink", isSet: false });
    expect(of("Tuscan Console", "console", "Mirror: L 100 cm")).toMatchObject({ role: "mirror", variantKey: "single:mirror" });
  });
  it("knows how many pieces one unit holds", () => {
    expect(of("Terracotta Whisper", "wall_art", "Size: 2 Wall Sconce")).toEqual({ role: "wall_light", pieces: 2, variantKey: "single:wall_light", isSet: false });
    expect(of("Terracotta Whisper", "wall_art", "Size: 1 Wall Sconce (W 20cm H 30cm)").pieces).toBe(1);
  });
  it("a whole set never uses the photo of one piece, and ordinary products are untouched", () => {
    expect(of("Cavo bathroom set", "bathroom", "Bathroom Sets: All Set")).toMatchObject({ variantKey: "set", isSet: true });
    expect(of("Bolya Coffee Table", "coffee_table", "Size: 90 cm")).toEqual({ role: "coffee_table", pieces: 1, variantKey: "", isSet: false });
  });
});

describe("which option of a set is offered", () => {
  it("a search for a basin or for wall art never returns the cheaper mirror or sconce of the same product", async () => {
    const { offered } = await import("@/server/services/catalog");
    const yes = (label: string, role: string, slug: string, drawable = true) => offered(label, role, slug, drawable);
    expect(yes("Bathroom Sets: Sink Only ( D 45 cm )", "sink", "terrava-sink")).toBe(true);
    expect(yes("Bathroom Sets: Mirror Only", "sink", "terrava-sink")).toBe(false);
    expect(yes("Size: 1 Wall Sconce (W 20cm H 30cm)", "wall_art", "terracotta-whisper")).toBe(false);
    expect(yes("Size: Tableau (L 100cm W 70cm)", "wall_art", "terracotta-whisper")).toBe(true);
    // no clean photo of the console alone: not offered for the picture, but it stays in the catalog
    expect(yes("Size: Console: W 120cm H 90cm", "console", "tuscan-console")).toBe(false);
    expect(yes("Size: Console: W 120cm H 90cm", "console", "tuscan-console", false)).toBe(true);
    expect(yes("Bathroom Sets: All Set", "sink", "cavo-bathroom-set")).toBe(false);
    expect(yes("Size: 90 cm", "coffee_table", "bolya-coffee-table")).toBe(true);
  });
});
