/**
 * Integration tests against a throwaway in-memory PGlite database
 * (real Postgres semantics, no external services, no AI costs).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { readFileSync, readdirSync } from "node:fs";

const PORT = 54400 + Math.floor(Math.random() * 500);
let db: PGlite;
let server: PGLiteSocketServer;

type Mods = {
  dbm: typeof import("@/server/db");
  authz: typeof import("@/server/authorization");
  queue: typeof import("@/server/jobs/queue");
  usage: typeof import("@/server/services/usage");
  designs: typeof import("@/server/services/designs");
  catalog: typeof import("@/server/services/catalog");
};
let m: Mods;
const user = (id: string) => ({ id, email: `${id}@t`, display_name: null, user_type: "customer" as const, locale: "en" as const, is_platform_admin: false });
let A: string, B: string, roomA: string, productId: string;

beforeAll(async () => {
  db = await PGlite.create();
  server = new PGLiteSocketServer({ db, port: PORT, host: "127.0.0.1", maxConnections: 16 });
  await server.start();
  process.env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${PORT}/postgres`;
  process.env.FREE_PLAN_MONTHLY_CREDITS = "2";
  process.env.GENERATION_CREDIT_COST = "1";
  for (const f of readdirSync("supabase/migrations").sort()) await db.exec(readFileSync(`supabase/migrations/${f}`, "utf8"));
  await db.exec(readFileSync("supabase/seed.sql", "utf8"));
  m = {
    dbm: await import("@/server/db"),
    authz: await import("@/server/authorization"),
    queue: await import("@/server/jobs/queue"),
    usage: await import("@/server/services/usage"),
    designs: await import("@/server/services/designs"),
    catalog: await import("@/server/services/catalog"),
  };
  const q1 = m.dbm.q1;
  A = (await q1<{ id: string }>("insert into profiles(email) values ('a@t') returning id"))!.id;
  B = (await q1<{ id: string }>("insert into profiles(email) values ('b@t') returning id"))!.id;
  const pA = (await q1<{ id: string }>("insert into projects(owner_user_id, name, market_code, currency) values ($1,'A','EG','USD') returning id", [A]))!.id;
  roomA = (await q1<{ id: string }>("insert into rooms(project_id, name) values ($1,'Living') returning id", [pA]))!.id;
  const org = (await q1<{ id: string }>("insert into organizations(name, slug, kind, status) values ('Test merchant','tm','merchant','active') returning id"))!.id;
  // Test-only rows in an isolated database (never in the real catalog).
  productId = (await q1<{ id: string }>(
    "insert into products(merchant_org_id, external_id, slug, name_en, design_role, min_price_minor, max_price_minor, currency, availability, moderation_status, style_tags) values ($1,'1','x','Stone Table','coffee_table',30000,30000,'USD','in_stock','approved','{modern}') returning id",
    [org],
  ))!.id;
  await q1("insert into products(merchant_org_id, external_id, slug, name_en, design_role, min_price_minor, currency, availability, moderation_status) values ($1,'2','y','Pending Table','coffee_table',100,'USD','in_stock','pending')", [org]);
  await q1("insert into products(merchant_org_id, external_id, slug, name_en, design_role, min_price_minor, currency, availability, moderation_status) values ($1,'3','z','Sold Out Table','coffee_table',100,'USD','out_of_stock','approved')", [org]);
  await q1("insert into product_market_availability select id, 'EG' from products");
}, 60000);

afterAll(async () => {
  await m?.dbm.pool().end();
  await server?.stop();
  await db?.close();
});

describe("tenant isolation", () => {
  it("owner can access their room; another customer gets 404", async () => {
    await expect(m.authz.assertRoomAccess(user(A), roomA)).resolves.toBeTruthy();
    await expect(m.authz.assertRoomAccess(user(B), roomA)).rejects.toMatchObject({ status: 404 });
  });
  it("invalid ids are rejected without hitting the database", async () => {
    await expect(m.authz.assertRoomAccess(user(A), "1 or 1=1")).rejects.toMatchObject({ status: 404 });
  });
  it("merchant data is limited to members", async () => {
    const org = (await m.dbm.q1<{ id: string }>("select id from organizations where slug='tm'"))!.id;
    await expect(m.authz.assertMerchantAccess(user(B), org, "catalog:read")).rejects.toMatchObject({ status: 404 });
  });
});

describe("catalog retrieval filters", () => {
  it("returns only approved, in-stock products within price", async () => {
    const r = await m.catalog.retrieveCandidates({ roles: ["coffee_table"], currency: "USD", market: "EG" });
    expect(r.map((x) => x.name)).toEqual(["Stone Table"]);
    expect(await m.catalog.retrieveCandidates({ roles: ["coffee_table"], currency: "USD", market: "EG", maxUnitPriceMinor: 1000 })).toHaveLength(0);
    expect(await m.catalog.retrieveCandidates({ roles: ["coffee_table"], currency: "EGP", market: "EG" })).toHaveLength(0);
  });
});

describe("jobs and credits", () => {
  it("is idempotent, reserves once, enforces limits, refunds on failure", async () => {
    const j1 = await m.queue.enqueueJob({ kind: "design", userId: A, roomId: roomA, payload: { prompt: "x" }, idempotencyKey: "k1" });
    const j1again = await m.queue.enqueueJob({ kind: "design", userId: A, roomId: roomA, payload: { prompt: "x" }, idempotencyKey: "k1" });
    expect(j1again.id).toBe(j1.id);
    expect((await m.usage.usageSummary(A)).used).toBe(1);

    const claimed = await m.queue.claimJob("w1");
    expect(claimed?.id).toBe(j1.id);
    expect(await m.queue.claimJob("w2")).toBeNull(); // atomic claim
    await m.queue.completeJob(j1.id, {});
    await m.queue.completeJob(j1.id, {}); // finalize is idempotent
    expect((await m.usage.usageSummary(A)).used).toBe(1);

    const j2 = await m.queue.enqueueJob({ kind: "design", userId: A, roomId: roomA, payload: {}, idempotencyKey: "k2" });
    await expect(m.queue.enqueueJob({ kind: "design", userId: A, roomId: roomA, payload: {}, idempotencyKey: "k3" })).rejects.toMatchObject({ status: 402 });
    const c2 = (await m.queue.claimJob("w1"))!;
    await m.queue.failJob(c2, "boom", false);
    expect((await m.usage.usageSummary(A)).used).toBe(1); // released
    expect((await m.dbm.q1<{ status: string }>("select status from generation_jobs where id=$1", [j2.id]))!.status).toBe("FAILED");
  });
});

describe("design versions", () => {
  it("edits create new versions and keep price snapshots", async () => {
    const item = { product_id: productId, variant_id: null, quantity: 2, unit_price_minor: 30000, currency: "USD", name_snapshot: "Stone Table", variant_label_snapshot: null, image_url_snapshot: null, product_url_snapshot: null, design_role: "coffee_table", placement: null, rationale: null };
    const v1 = await m.designs.createVersion({ roomId: roomA, parentId: null, userId: A, currency: "USD", budgetMinor: 50000, items: [item], prompt: "p", brief: {}, plan: {}, warnings: [], changeSummary: "v1", sourceImageId: null, imagePath: "renders/x.jpg", imageMeta: null, imageStatus: "current" });
    expect(v1.subtotal_minor).toBe(60000);
    await m.dbm.q("update products set min_price_minor = 99999 where id=$1", [productId]);
    const v2 = await m.designs.deriveVersion(v1, A, [{ ...item, quantity: 1 }], "qty");
    expect(v2.version_number).toBe(v1.version_number + 1);
    expect(v2.parent_id).toBe(v1.id);
    expect(v2.subtotal_minor).toBe(30000); // snapshot, not the new catalog price
    expect(v2.image_status).toBe("stale");
    expect((await m.designs.getVersion(v1.id))!.subtotal_minor).toBe(60000); // v1 untouched
  });
});
