import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { colourWord } from "@/server/ai/colour-words";

const dir = join("catalog-data", "shaheen-farouk-designs", "refs");
const entries = (JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as { entries: { file: string; product: string; url: string }[] }).entries;
const word = (product: string) => colourWord(readFileSync(join(dir, entries.find((e) => e.product === product)!.file)));

describe("colour of a product in one word", () => {
  it("names plain products", async () => {
    expect(await word("Textura Lamp")).toBe("white");
    expect(await word("Strata Side Table")).toBe("light grey");
    expect(await word("Brisa Wall Light")).toBe("olive green");
    expect(await word("Seashell Pendant")).toBe("terracotta");
    expect(await word("Wildflower Sink")).toMatch(/black|dark grey/);
    expect(await word("Basino bathroom set")).toBe("taupe"); // was "brown", and came back as brown wood
    expect(["cream", "white", "beige"]).toContain(await word("Kora Side Table"));
    expect(["cream", "beige"]).toContain(await word("Shella Wall Light")); // was "white", and came back pure white
  });
  it("says nothing about patterned pieces or pieces of two colours", async () => {
    for (const p of ["Fresco Planter Pot", "Solvia Planter Pot", "Ravello Lemon Pot", "Emerald Geode Planter", "Tiba Side Table"]) expect(await word(p)).toBeNull();
  });
});
