/**
 * Server-side authorization. Every data access by id goes through one of
 * these checks — hiding UI is never the protection. Unauthorized and
 * missing resources both return 404 so ids cannot be probed.
 */
import { q1 } from "@/server/db";
import { HttpError } from "@/server/http-error";
import type { CurrentUser } from "@/server/auth/session";

/** Projects: owner, or a member of the studio organization that owns it. */
const PROJECT_ACCESS = `(p.owner_user_id = $2 or exists (
  select 1 from organization_members m where m.organization_id = p.organization_id and m.user_id = $2))`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function assertUuid(id: string, what = "Resource") {
  if (!UUID_RE.test(id)) throw new HttpError(404, `${what} not found`);
}

export async function assertProjectAccess(user: CurrentUser, projectId: string) {
  assertUuid(projectId, "Project");
  const row = await q1<{ id: string }>(`select p.id from projects p where p.id = $1 and ${PROJECT_ACCESS}`, [projectId, user.id]);
  if (!row) throw new HttpError(404, "Project not found");
}

export async function assertRoomAccess(user: CurrentUser, roomId: string) {
  assertUuid(roomId, "Room");
  const row = await q1<{ id: string; project_id: string; currency: string; market_code: string }>(
    `select r.id, r.project_id, p.currency, p.market_code from rooms r join projects p on p.id = r.project_id where r.id = $1 and ${PROJECT_ACCESS}`,
    [roomId, user.id],
  );
  if (!row) throw new HttpError(404, "Room not found");
  return row;
}

export async function assertVersionAccess(user: CurrentUser, versionId: string) {
  assertUuid(versionId, "Design");
  const row = await q1<{ id: string; room_id: string }>(
    `select v.id, v.room_id from design_versions v join rooms r on r.id = v.room_id join projects p on p.id = r.project_id
      where v.id = $1 and ${PROJECT_ACCESS}`,
    [versionId, user.id],
  );
  if (!row) throw new HttpError(404, "Design not found");
  return row;
}

/** Merchant catalog access: owner/admin always; staff only with an explicit permission. */
export async function assertMerchantAccess(user: CurrentUser, orgId: string, permission: "catalog:read" | "catalog:write" | "analytics:read" | "billing:manage") {
  if (user.is_platform_admin) return;
  assertUuid(orgId, "Organization");
  const m = await q1<{ role: string; permissions: string[] }>(
    `select m.role, m.permissions from organization_members m join organizations o on o.id = m.organization_id
      where m.organization_id = $1 and m.user_id = $2 and o.kind = 'merchant'`,
    [orgId, user.id],
  );
  if (!m) throw new HttpError(404, "Organization not found");
  if (m.role === "owner" || m.role === "admin") return;
  if (permission === "billing:manage" || !m.permissions.includes(permission)) throw new HttpError(403, "Missing permission");
}

export function assertAdmin(user: CurrentUser) {
  if (!user.is_platform_admin) throw new HttpError(404, "Not found");
}
