/** Desktop privacy rule: nothing goes to an online AI service until the owner turns "Online AI" on in Settings. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const setting = { value: {} as { allowed?: boolean } };
vi.mock("@/server/services/app-settings", () => ({ getSetting: async () => setting.value }));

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

  it("the website is also off by default (owner consent needed)", async () => {
    delete process.env.DECORATE_DESKTOP;
    delete process.env.ONLINE_AI;
    setting.value = {};
    const r = await import("@/server/ai/registry");
    await r.syncOnlineConsent();
    expect(r.onlineAIAllowed()).toBe(false);
  });

  it("a hosted website operator can turn it on with ONLINE_AI=on", async () => {
    delete process.env.DECORATE_DESKTOP;
    process.env.ONLINE_AI = "on";
    const r = await import("@/server/ai/registry");
    expect(r.onlineAIAllowed()).toBe(true);
    delete process.env.ONLINE_AI;
  });

  it("ONLINE_AI=on does not override the desktop app's consent", async () => {
    process.env.DECORATE_DESKTOP = "1";
    process.env.ONLINE_AI = "on";
    setting.value = {};
    const r = await import("@/server/ai/registry");
    await r.syncOnlineConsent();
    expect(r.onlineAIAllowed()).toBe(false);
    delete process.env.ONLINE_AI;
  });
});
