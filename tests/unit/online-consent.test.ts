/** Privacy rule: nothing goes to an online AI service until the person it belongs to allows it, each account for itself. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ME = "me", OTHER = "other";
const setting = { value: {} as { allowed?: boolean }, old: {} as { allowed?: boolean; by?: string } };
vi.mock("@/server/services/app-settings", () => ({
  getSetting: async (key: string, fallback: unknown) => (key === `online_ai:${ME}` ? (setting.value.allowed === undefined ? fallback : setting.value) : key === "online_ai" ? setting.old : fallback),
}));

describe("online AI consent (desktop)", () => {
  // These tests are about the live provider choice: pin it, whatever the runner sets (CI runs with AI_MODE=mock).
  const saved = { AI_MODE: process.env.AI_MODE, IMAGE_PROVIDER: process.env.IMAGE_PROVIDER, LLM_MODE: process.env.LLM_MODE };
  beforeEach(() => {
    vi.resetModules();
    process.env.DECORATE_DESKTOP = "1";
    process.env.AI_MODE = "auto";
    process.env.IMAGE_PROVIDER = "auto";
    process.env.LLM_MODE = "auto";
    setting.value = {};
    setting.old = {};
  });
  afterEach(() => {
    delete process.env.DECORATE_DESKTOP;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("is off by default: rules planner and the local engine only", async () => {
    const r = await import("@/server/ai/registry");
    expect(await r.syncOnlineConsent(ME)).toBe(false);
    expect(r.getTextProvider()).toBeNull();
    expect(r.getImageProvider()?.info.id).toBe("local");
    expect(r.describeAIMode().online).toBe(false);
  });

  it("uses the free online services only after the person allows them", async () => {
    setting.value = { allowed: true };
    const r = await import("@/server/ai/registry");
    expect(await r.syncOnlineConsent(ME)).toBe(true);
    expect(r.getTextProvider()?.info.label).toContain("Pollinations");
    expect(r.getImageProvider()?.info.id).toBe("auto");
  });

  it("turning it off again takes effect at the next request", async () => {
    setting.value = { allowed: true };
    const r = await import("@/server/ai/registry");
    await r.syncOnlineConsent(ME);
    setting.value = { allowed: false };
    await r.syncOnlineConsent(ME);
    expect(r.getTextProvider()).toBeNull();
  });

  it("one person's permission does not count for another account, or for no account", async () => {
    setting.value = { allowed: true };
    const r = await import("@/server/ai/registry");
    await r.syncOnlineConsent(ME);
    expect(r.getReferenceRenderProvider()).not.toBeNull();
    for (const who of [OTHER, null]) {
      await r.syncOnlineConsent(who);
      expect(r.photosAllowed()).toBe(false);
      expect(r.getReferenceRenderProvider()).toBeNull();
      expect(r.getPhotoEditProvider()).toBeNull();
    }
  });

  it("a permission from an older version counts only for the account that gave it", async () => {
    setting.old = { allowed: true, by: ME };
    const r = await import("@/server/ai/registry");
    expect(await r.syncOnlineConsent(ME)).toBe(true);
    expect(await r.syncOnlineConsent(OTHER)).toBe(false);
    setting.value = { allowed: false };
    expect(await r.syncOnlineConsent(ME)).toBe(false);
  });

  it("the website is also off by default (consent needed)", async () => {
    delete process.env.DECORATE_DESKTOP;
    delete process.env.ONLINE_AI;
    setting.value = {};
    const r = await import("@/server/ai/registry");
    await r.syncOnlineConsent(ME);
    expect(r.onlineAIAllowed()).toBe(false);
  });

  it("a hosted website operator can turn on the planner with ONLINE_AI=on", async () => {
    delete process.env.DECORATE_DESKTOP;
    process.env.ONLINE_AI = "on";
    const r = await import("@/server/ai/registry");
    expect(r.onlineAIAllowed()).toBe(true);
    // … for the planner's texts, never for somebody's room photo.
    await r.syncOnlineConsent(OTHER);
    expect(r.getTextProvider()).not.toBeNull();
    expect(r.getReferenceRenderProvider()).toBeNull();
    expect(r.getImageProvider()?.info.id).toBe("local");
    delete process.env.ONLINE_AI;
  });

  it("ONLINE_AI=on does not override the desktop app's consent", async () => {
    process.env.DECORATE_DESKTOP = "1";
    process.env.ONLINE_AI = "on";
    setting.value = {};
    const r = await import("@/server/ai/registry");
    await r.syncOnlineConsent(ME);
    expect(r.onlineAIAllowed()).toBe(false);
    delete process.env.ONLINE_AI;
  });
});
