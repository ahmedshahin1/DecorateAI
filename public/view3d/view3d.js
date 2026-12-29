// The 3-D / AR page. Works from the app and from any plain web server: no account, no keys, no project data.
// The camera picture in AR is handled by the phone itself; this page never receives or sends it.
const T = {
  en: {
    dir: "ltr", other: "العربية", ar: "View in your room",
    size: (s) => `${s.w} cm wide × ${s.d} cm deep × ${s.h} cm high`,
    can: "Point the phone at the floor, move it slowly, then tap to place the piece. It appears at its real size.",
    cannot: "Turn the piece with your mouse or finger. To see it in your own room, open this page on a phone that supports AR.",
    note: "The size is the merchant's. The shape is rebuilt from the product photo, so the sides and back are an estimate.",
    shop: "Open in the store", loading: "Loading the 3D piece…", loadError: "The 3D piece could not be loaded. Check the connection and reload the page.",
    arError: "AR could not start on this device. You can still turn the piece here.", placed: "Placed. Drag to move it, use two fingers to turn it.",
  },
  ar: {
    dir: "rtl", other: "English", ar: "شاهدها في غرفتك",
    size: (s) => `العرض ${s.w} سم × العمق ${s.d} سم × الارتفاع ${s.h} سم`,
    can: "وجّه الهاتف نحو الأرض وحرّكه ببطء، ثم اضغط لوضع القطعة. تظهر بحجمها الحقيقي.",
    cannot: "أدر القطعة بالماوس أو بإصبعك. لرؤيتها في غرفتك افتح هذه الصفحة على هاتف يدعم الواقع المعزز.",
    note: "المقاسات من التاجر. الشكل مُعاد بناؤه من صورة المنتج، لذلك الجوانب والخلف تقديرية.",
    shop: "افتحها في المتجر", loading: "جارٍ تحميل القطعة…", loadError: "تعذّر تحميل القطعة. تحقّق من الاتصال ثم أعد تحميل الصفحة.",
    arError: "تعذّر تشغيل الواقع المعزز على هذا الجهاز. ما زال بإمكانك تدوير القطعة هنا.", placed: "تم وضعها. اسحب لتحريكها واستخدم إصبعين لتدويرها.",
  },
};
const $ = (id) => document.getElementById(id);
const url = new URL(location.href);
const lang = url.searchParams.get("lang") === "ar" ? "ar" : "en";
const t = T[lang], viewer = $("viewer");
document.documentElement.lang = lang;
document.documentElement.dir = t.dir;
$("ar").textContent = t.ar; $("shop").textContent = t.shop; $("note").textContent = t.note; $("lang").textContent = t.other;

const products = await (await fetch("products.json")).json();
let current = products.find((p) => p.slug === url.searchParams.get("p")) ?? products[0];
const status = (text) => { $("status").textContent = text; };

function show(p) {
  current = p;
  url.searchParams.set("p", p.slug);
  history.replaceState(null, "", url);
  const o = new URL(url); o.searchParams.set("lang", lang === "ar" ? "en" : "ar"); $("lang").href = o.href;
  for (const b of $("tabs").children) b.setAttribute("aria-selected", String(b.dataset.slug === p.slug));
  $("name").textContent = p.name; $("size").textContent = t.size(p.size_cm); $("shop").href = p.url;
  $("bar").className = ""; $("bar").style.width = "0"; status(t.loading);
  viewer.alt = `${p.name}, ${t.size(p.size_cm)}`; viewer.src = p.model;
}
for (const p of products) {
  const b = document.createElement("button");
  b.type = "button"; b.role = "tab"; b.dataset.slug = p.slug; b.textContent = p.name; b.onclick = () => show(p);
  $("tabs").append(b);
}
viewer.addEventListener("progress", (e) => { $("bar").style.width = `${e.detail.totalProgress * 100}%`; });
viewer.addEventListener("load", () => { status(""); $("bar").className = "done"; viewer.cameraOrbit = "25deg 74deg auto"; $("how").textContent = viewer.canActivateAR ? t.can : t.cannot; });
viewer.addEventListener("error", () => { status(t.loadError); });
viewer.addEventListener("ar-status", (e) => { status(e.detail.status === "failed" ? t.arError : e.detail.status === "object-placed" ? t.placed : ""); });
$("how").textContent = t.cannot;
show(current);
