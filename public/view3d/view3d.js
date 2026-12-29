// The stand-alone 3-D / AR page: all approved products, or the one named in the address (?p=…). Works from the app and from
// any plain web server.
import { mountViewer } from "./viewer.js";
const url = new URL(location.href), lang = url.searchParams.get("lang") === "ar" ? "ar" : "en", ar = lang === "ar", $ = (id) => document.getElementById(id);
document.documentElement.lang = lang; document.documentElement.dir = ar ? "rtl" : "ltr";
$("shop").textContent = ar ? "افتحها في المتجر" : "Open in the store"; $("lang").textContent = ar ? "English" : "العربية";
const products = await (await fetch("products.json")).json();
const titleOf = (p) => (ar && p.name_ar) || p.name;

function onShow(e) {
  url.searchParams.set("p", e.id); history.replaceState(null, "", url);
  const o = new URL(url); o.searchParams.set("lang", ar ? "en" : "ar"); $("lang").href = o.href;
  for (const b of $("tabs").children) b.setAttribute("aria-selected", String(b.dataset.slug === e.slug));
  $("name").textContent = titleOf(e); $("shop").href = e.url; document.title = `${titleOf(e)} — Decorate AI`;
}
const open = (slug, id) => mountViewer($("stage"), { entries: products.filter((p) => p.slug === slug), id, lang, onShow });
for (const p of products.filter((x, i) => products.findIndex((y) => y.slug === x.slug) === i)) {
  const b = document.createElement("button");
  b.type = "button"; b.role = "tab"; b.dataset.slug = p.slug; b.textContent = titleOf(p); b.onclick = () => open(p.slug);
  $("tabs").append(b);
}
const asked = url.searchParams.get("p"), first = products.find((p) => p.id === asked) ?? products.find((p) => p.slug === asked) ?? products[0];
await open(first.slug, first.id);
