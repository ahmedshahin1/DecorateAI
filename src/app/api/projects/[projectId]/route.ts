/** Project management: backup export (GET), rename / duplicate (POST). Delete is the projects page's server action. */
import { z } from "zod";
import { assertUuid } from "@/server/authorization";
import { api } from "@/server/page-helpers";
import { duplicateProject, exportProject, renameProject } from "@/server/services/project-backup";

type Ctx = { params: Promise<{ projectId: string }> };

export const GET = api<Ctx>(async (_req, user, ctx) => {
  const { projectId } = await ctx.params;
  assertUuid(projectId, "Project");
  const data = await exportProject(user, projectId);
  const name = `${String(data.project.name).replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "project"}.decorate.json`;
  return new Response(JSON.stringify(data), { headers: { "content-type": "application/json", "content-disposition": `attachment; filename="${encodeURIComponent(name)}"; filename*=UTF-8''${encodeURIComponent(name)}` } });
});

const Body = z.discriminatedUnion("action", [z.object({ action: z.literal("rename"), name: z.string().trim().min(1).max(120) }), z.object({ action: z.literal("duplicate") })]);

export const POST = api<Ctx>(async (req, user, ctx) => {
  const { projectId } = await ctx.params;
  assertUuid(projectId, "Project");
  const b = Body.parse(await req.json());
  if (b.action === "rename") {
    await renameProject(user, projectId, b.name);
    return { ok: true };
  }
  return duplicateProject(user, projectId);
});
