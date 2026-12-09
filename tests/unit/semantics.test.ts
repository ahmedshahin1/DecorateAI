import { describe, expect, it } from "vitest";
import { fitsRoom, productSemantics } from "@/server/catalog/product-semantics";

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
