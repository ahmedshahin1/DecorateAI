/**
 * In-app control of the local AI engine when the app runs from source (see engine-manager.ts). Owner account only,
 * fixed actions only — no command or path comes from the request. The desktop app uses its IPC bridge instead.
 */
import { z } from "zod";
import { HttpError } from "@/server/http-error";
import { api } from "@/server/page-helpers";
import { engineStatusFull, managedEngine } from "@/server/system/engine-manager";

export const dynamic = "force-dynamic";

const managed = () => {
  const rt = managedEngine();
  if (!rt) throw new HttpError(404, "The local AI engine is managed by the desktop app or the server administrator here");
  return rt;
};

export const GET = api(async () => {
  const st = engineStatusFull();
  if (!st) return { managed: false };
  const rt = managed();
  return { managed: true, status: st, health: await rt.health() };
});

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("plan"), torch: z.enum(["cpu", "cu124"]), packs: z.array(z.string().max(40)).max(8).default([]) }),
  z.object({ action: z.literal("install"), torch: z.enum(["cpu", "cu124"]), packs: z.array(z.string().max(40)).max(8).default([]) }),
  z.object({ action: z.enum(["cancel", "verify", "repair", "start", "stop", "restart"]) }),
]);

export const POST = api(async (req, user) => {
  if (!user.is_platform_admin) throw new HttpError(403, "Only this computer's owner account can manage the local AI engine");
  const rt = managed();
  const b = Body.parse(await req.json());
  const known = new Set(rt.manifest().packs.map((p) => p.id));
  const packs = "packs" in b ? b.packs.filter((p) => known.has(p)) : [];
  switch (b.action) {
    case "plan":
      return rt.plan(b.torch, packs);
    case "install":
      void rt.install({ torch: b.torch, packs }).then(() => rt.start()).catch((e: Error) => console.log(`[ai] install failed: ${e.message}`));
      return { started: true };
    case "cancel":
      rt.cancel();
      return { ok: true };
    case "verify":
      return rt.verify();
    case "repair":
      void rt.repair().catch((e: Error) => console.log(`[ai] repair failed: ${e.message}`));
      return { started: true };
    case "start":
      await rt.start();
      return engineStatusFull();
    case "stop":
      await rt.stop();
      return engineStatusFull();
    case "restart":
      await rt.restart();
      return engineStatusFull();
  }
});
