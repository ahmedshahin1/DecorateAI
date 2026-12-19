/** An app update that adds a file to an installed pack (the lite cut-out model) is detected without hashing everything. */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AiRuntime } from "@/runtime/ai-runtime";

describe("installed pack gained files", () => {
  it("lists only the files of installed packs that are missing", () => {
    const data = mkdtempSync(join(tmpdir(), "rt-"));
    const rt = new AiRuntime({ dataDir: data, appDir: process.cwd(), log: () => {} });
    const manifest = rt.manifest();
    const core = manifest.packs.find((p) => p.id === "core3d")!;
    for (const f of core.files.filter((f) => f.dest !== "birefnet_lite.onnx")) {
      const dest = join(data, "models", ...f.dest.split("/"));
      mkdirSync(join(dest, ".."), { recursive: true });
      writeFileSync(dest, "x");
    }
    writeFileSync(join(data, "ai-runtime", "state.json"), JSON.stringify({ packs: { core3d: { installedAt: "2026-12-13", files: 16, bytes: 1 } } }));
    expect(rt.missingPackFiles()).toEqual(["birefnet_lite.onnx"]);
  });
  it("packs the owner did not install are not touched", () => {
    const data = mkdtempSync(join(tmpdir(), "rt-"));
    const rt = new AiRuntime({ dataDir: data, appDir: process.cwd(), log: () => {} });
    writeFileSync(join(data, "ai-runtime", "state.json"), JSON.stringify({ packs: {} }));
    expect(rt.missingPackFiles()).toEqual([]);
  });
});
