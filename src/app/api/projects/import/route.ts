/** Imports a project backup (.decorate.json) as a new project of the current user. */
import { HttpError } from "@/server/http-error";
import { api } from "@/server/page-helpers";
import { rateLimit } from "@/lib/rate-limit";
import { importProject } from "@/server/services/project-backup";

export const POST = api(async (req, user) => {
  rateLimit(`import:${user.id}`, 10, 60_000);
  const text = await req.text();
  if (text.length > 400e6) throw new HttpError(413, "Backup too large");
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new HttpError(422, "This is not a Decorate AI project backup");
  }
  return importProject(user, data);
});
