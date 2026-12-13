/**
 * Exports of one design version: the render (PNG / JPEG), a before/after image, the product list (CSV) and a
 * printable quote (HTML; the desktop app saves it as PDF). Prices are the catalog prices stored on the version.
 */
import sharp from "sharp";
import { z } from "zod";
import { getFile } from "@/lib/storage";
import { computeBudget, formatMoney } from "@/lib/currency";
import { BRAND_NAME } from "@/config/brand";
import { assertVersionAccess } from "@/server/authorization";
import { q1 } from "@/server/db";
import { HttpError } from "@/server/http-error";
import { api } from "@/server/page-helpers";
import { getItems, getVersion } from "@/server/services/designs";

const Format = z.enum(["png", "jpeg", "before_after", "csv", "quote"]);
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const csvCell = (s: unknown) => {
  const v = String(s ?? "");
  // Neutralise spreadsheet formulas (CSV injection) and quote every cell.
  return `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
};
const label = (text: string, w: number) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="56"><rect width="100%" height="100%" fill="rgba(31,29,26,0.78)"/><text x="20" y="37" font-family="Arial, sans-serif" font-size="26" fill="#f7f4ee">${esc(text)}</text></svg>`);

export const GET = api<{ params: Promise<{ versionId: string }> }>(async (req, user, ctx) => {
  const { versionId } = await ctx.params;
  await assertVersionAccess(user, versionId);
  const u = new URL(req.url).searchParams;
  const format = Format.parse(u.get("format"));
  const v = (await getVersion(versionId))!;
  const room = await q1<{ name: string; project_name: string }>("select r.name, p.name as project_name from rooms r join projects p on p.id=r.project_id where r.id=$1", [v.room_id]);
  const base = `${(room?.project_name ?? "design").replace(/[^\p{L}\p{N}]+/gu, "-")}-v${v.version_number}`.slice(0, 80);
  const disp = (name: string) => `attachment; filename="${encodeURIComponent(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`;
  const items = await getItems(versionId);

  if (format === "png" || format === "jpeg" || format === "before_after") {
    if (!v.image_path || v.image_status === "failed") throw new HttpError(409, "This version has no picture to export");
    const after = await getFile(v.image_path);
    if (format !== "before_after") {
      const out = format === "png" ? await sharp(after).png().toBuffer() : await sharp(after).jpeg({ quality: 95 }).toBuffer();
      return new Response(new Uint8Array(out), { headers: { "content-type": `image/${format}`, "content-disposition": disp(`${base}.${format === "png" ? "png" : "jpg"}`) } });
    }
    const src = v.source_image_id ? await q1<{ storage_path: string }>("select storage_path from room_images where id=$1", [v.source_image_id]) : null;
    if (!src) throw new HttpError(409, "The room photo of this version was deleted");
    const meta = await sharp(after).metadata();
    const w = meta.width ?? 1200, h = meta.height ?? 900;
    const before = await sharp(await getFile(src.storage_path)).rotate().resize(w, h, { fit: "cover" }).toBuffer();
    const out = await sharp({ create: { width: w * 2 + 8, height: h, channels: 3, background: "#ffffff" } })
      .composite([
        { input: before, left: 0, top: 0 },
        { input: after, left: w + 8, top: 0 },
        { input: label("Before", 180), left: 16, top: 16 },
        { input: label(`After — v${v.version_number}`, 300), left: w + 24, top: 16 },
      ])
      .jpeg({ quality: 92 })
      .toBuffer();
    return new Response(new Uint8Array(out), { headers: { "content-type": "image/jpeg", "content-disposition": disp(`${base}-before-after.jpg`) } });
  }

  const budget = computeBudget(items, v.budget_minor);
  if (format === "csv") {
    const rows = [["Product", "Option", "Quantity", `Unit price (${v.currency})`, `Line total (${v.currency})`, "Merchant link"]];
    const major = (m: number | null) => (m === null ? "" : (m / 100).toFixed(2));
    for (const i of items) rows.push([i.name_snapshot, i.variant_label_snapshot ?? "", String(i.quantity), major(i.unit_price_minor), major(i.unit_price_minor === null ? null : i.unit_price_minor * i.quantity), i.product_url_snapshot ?? ""]);
    rows.push(["Products subtotal", "", "", "", major(budget.subtotal_minor), ""]);
    if (budget.unknown_price_items) rows.push([`${budget.unknown_price_items} item(s) without a published price`, "", "", "", "", ""]);
    rows.push(["Delivery and taxes are not included (not published by the merchant)", "", "", "", "", ""]);
    const csv = "﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
    return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": disp(`${base}-products.csv`) } });
  }

  // Printable quote (HTML). Uses the stored image through the authorised file route.
  const money = (m: number | null) => formatMoney(m, v.currency, user.locale);
  const date = new Date().toLocaleDateString(user.locale === "ar" ? "ar-EG" : "en-GB", { year: "numeric", month: "long", day: "numeric" });
  const html = `<!doctype html><html lang="${user.locale}" dir="${user.locale === "ar" ? "rtl" : "ltr"}"><head><meta charset="utf-8"><title>${esc(base)} — quote</title>
<style>body{font:14px/1.45 "Segoe UI",Arial,sans-serif;color:#1f1d1a;margin:32px}h1{font:600 24px Georgia,serif;margin:0}table{width:100%;border-collapse:collapse;margin-top:16px}th,td{padding:6px 8px;border-bottom:1px solid #e4ddd1;text-align:start;vertical-align:top}td.n{text-align:end;white-space:nowrap}img.r{width:100%;max-height:420px;object-fit:contain;margin-top:16px;border:1px solid #e4ddd1}.m{color:#6f675c;font-size:12px}tfoot td{font-weight:600}@media print{body{margin:12mm}}</style></head><body>
<h1>${esc(BRAND_NAME)} — ${user.locale === "ar" ? "عرض سعر" : "Quote"}</h1>
<p class="m">${esc(room?.project_name)} · ${esc(room?.name)} · ${user.locale === "ar" ? "النسخة" : "Version"} ${v.version_number} · ${esc(date)}</p>
${v.image_path && v.image_status !== "failed" ? `<img class="r" src="/api/files/design/${v.id}" alt="">` : ""}
<table><thead><tr><th>${user.locale === "ar" ? "المنتج" : "Product"}</th><th>${user.locale === "ar" ? "الاختيار" : "Option"}</th><th class="n">${user.locale === "ar" ? "الكمية" : "Qty"}</th><th class="n">${user.locale === "ar" ? "سعر الوحدة" : "Unit price"}</th><th class="n">${user.locale === "ar" ? "الإجمالي" : "Total"}</th></tr></thead><tbody>
${items.map((i) => `<tr><td>${esc(i.name_snapshot)}</td><td>${esc(i.variant_label_snapshot ?? "")}</td><td class="n">${i.quantity}</td><td class="n">${esc(money(i.unit_price_minor))}</td><td class="n">${esc(money(i.unit_price_minor === null ? null : i.unit_price_minor * i.quantity))}</td></tr>`).join("")}
</tbody><tfoot><tr><td colspan="4">${user.locale === "ar" ? "إجمالي المنتجات" : "Products subtotal"}</td><td class="n">${esc(money(budget.subtotal_minor))}</td></tr></tfoot></table>
<p class="m">${user.locale === "ar" ? "الأسعار من قائمة أسعار التاجر المعتمدة. التوصيل والضرائب غير مشمولة. الصورة تصور تقريبي." : "Prices from the merchant's approved price list. Delivery and taxes not included. The picture is an approximate visualisation."}${budget.unknown_price_items ? ` ${budget.unknown_price_items} item(s) have no published price.` : ""}</p>
</body></html>`;
  const download = u.get("download") === "1";
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'", ...(download ? { "content-disposition": disp(`${base}-quote.html`) } : {}) } });
});
