/** A failed render's reason must reach the workspace, also from versions saved before the image_meta fix. */
import { describe, expect, it } from "vitest";
import { metaObject } from "@/components/workspace/render-status";

describe("render meta", () => {
  it("reads a plain object", () => {
    expect(metaObject({ render_error: { kind: "engine_not_running" } })?.render_error?.kind).toBe("engine_not_running");
  });
  it("reads the legacy [null, {...}] form (old coalesce of a JSON null)", () => {
    expect(metaObject([null, { render_error: { kind: "3d_unavailable", reason: "engine down" } }])?.render_error?.reason).toBe("engine down");
  });
  it("null and scalars give null", () => {
    expect(metaObject(null)).toBeNull();
    expect(metaObject("x")).toBeNull();
  });
});
