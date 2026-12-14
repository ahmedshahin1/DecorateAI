/** Desktop privacy rule: nothing goes to an online AI service until the owner turns "Online AI" on in Settings. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const setting = { value: {} as { allowed?: boolean } };
vi.mock("@/server/services/app-settings", () => ({ getSetting: async () => setting.value }));

describe("online AI consent (desktop)", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.DECORATE_DESKTOP = "1";
    setting.value = {};
  });
  afterEach(() => {
    delete process.env.DECORATE_DESKTOP;
  });

  it("is off by default: rules planner and the local engine only", async () => {
    const r = await import("@/server/ai/registry");
    expect(await r.syncOnlineConsent()).toBe(false);
    expect(r.getTextProvider()).toBeNull();
    expect(r.getImageProvider()?.info.id).toBe("local");
    expect(r.describeAIMode().online).toBe(false);
  });

  it("uses the free online services only after the owner allows them", async () => {
    setting.value = { allowed: true };
    const r = await import("@/server/ai/registry");
    expect(await r.syncOnlineConsent()).toBe(true);
    expect(r.getTextProvider()?.info.label).toContain("Pollinations");
    expect(r.getImageProvider()?.info.id).toBe("auto");
  });

  it("turning it off again takes effect at the next request", async () => {
    setting.value = { allowed: true };
    const r = await import("@/server/ai/registry");
    await r.syncOnlineConsent();
    setting.value = { allowed: false };
    await r.syncOnlineConsent();
    expect(r.getTextProvider()).toBeNull();
  });

  it("the website (not desktop) keeps its configured providers", async () => {
    delete process.env.DECORATE_DESKTOP;
    const r = await import("@/server/ai/registry");
    expect(r.onlineAIAllowed()).toBe(true);
  });
});
