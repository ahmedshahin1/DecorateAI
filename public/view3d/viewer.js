// One product in 3-D, and in the visitor's own room on a phone. Used by the stand-alone page (index.html) and by the product
// page of the app. No account, no keys, no project data: the QR code holds only the address of the public product page.
// The camera picture in AR is handled by the phone itself; this code never receives or sends it.
const T = {
  en: {
    ar: "View in your room", sizes: "Size", size: (s) => `${s.w} cm wide × ${s.d} cm deep × ${s.h} cm high`,
    floor: "Point the phone at the floor, move it slowly, then tap to place the piece. It appears at its real size.",
    table: "Point the phone at the table or shelf where the piece should stand, move it slowly, then tap. It appears at its real size.",
    wall: "Point the phone at the wall, move it slowly, then place the piece. It appears at its real size.",
    ceiling: "This piece hangs from the ceiling. Phones cannot place pieces on a ceiling, so it is shown in 3D only.",
    turn: "Turn the piece with your mouse or finger.",
    scan: "See it in your room", scanHow: "Scan this with your phone's camera, then tap “View in your room”.",
    noPhone: "The view in your own room works on a phone. The phone address of this test version is not set up yet.",
    phoneNo: "This phone or browser cannot start AR. On an iPhone or iPad use Safari; on Android a phone with Google Play Services for AR.",
    loading: "Loading the 3D piece…", loadError: "The 3D piece could not be loaded. Check the connection and reload the page.",
    arError: "AR could not start on this device. You can still turn the piece here.", placed: "Placed. Drag to move it, use two fingers to turn it.",
    exact: "Width and height are the merchant's.", exactAll: "The size is the merchant's.",
    limits: { back: "The back is not in the product photo; it repeats the front.", inside: "Wall thickness and depth inside are our estimate.", wall_depth: "The catalog gives no depth; 10 cm is our estimate.", balls: "The size and place of the balls are measured from the photo.", tiles: "The surface is a sample of the real material, not a copy of one piece.", shade_light: "The lamp is shown as photographed; it does not light your room." },
  },
  ar: {
    ar: "شاهدها في غرفتك", sizes: "المقاس", size: (s) => `العرض ${s.w} سم × العمق ${s.d} سم × الارتفاع ${s.h} سم`,
    floor: "وجّه الهاتف نحو الأرض وحرّكه ببطء، ثم اضغط لوضع القطعة. تظهر بحجمها الحقيقي.",
    table: "وجّه الهاتف نحو الطاولة أو الرف الذي ستوضع عليه القطعة وحرّكه ببطء، ثم اضغط. تظهر بحجمها الحقيقي.",
    wall: "وجّه الهاتف نحو الحائط وحرّكه ببطء، ثم ضع القطعة. تظهر بحجمها الحقيقي.",
    ceiling: "هذه القطعة تُعلَّق في السقف. لا تستطيع الهواتف وضع القطع على السقف، لذلك تُعرض هنا ثلاثية الأبعاد فقط.",
    turn: "أدر القطعة بالماوس أو بإصبعك.",
    scan: "شاهدها في غرفتك", scanHow: "امسح الرمز بكاميرا هاتفك، ثم اضغط «شاهدها في غرفتك».",
    noPhone: "المشاهدة داخل غرفتك تعمل على الهاتف. رابط الهاتف لهذه النسخة التجريبية لم يُجهَّز بعد.",
    phoneNo: "هذا الهاتف أو المتصفح لا يدعم الواقع المعزز. على آيفون أو آيباد استخدم Safari، وعلى أندرويد هاتفًا يدعم خدمات Google Play للواقع المعزز.",
    loading: "جارٍ تحميل القطعة…", loadError: "تعذّر تحميل القطعة. تحقّق من الاتصال ثم أعد تحميل الصفحة.",
    arError: "تعذّر تشغيل الواقع المعزز على هذا الجهاز. ما زال بإمكانك تدوير القطعة هنا.", placed: "تم وضعها. اسحب لتحريكها واستخدم إصبعين لتدويرها.",
    exact: "العرض والارتفاع من التاجر.", exactAll: "المقاسات من التاجر.",
    limits: { back: "ظهر القطعة غير ظاهر في صورة المنتج؛ وهو هنا تكرار للواجهة.", inside: "سُمك الجدار والعمق الداخلي تقديريان.", wall_depth: "الكتالوج لا يذكر العمق؛ 10 سم هو تقديرنا.", balls: "حجم الكرات ومكانها مقاسان من الصورة.", tiles: "السطح عيّنة من الخامة الحقيقية وليس نسخة من قطعة بعينها.", shade_light: "المصباح يظهر كما في الصورة ولا يضيء غرفتك." },
  },
};
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
/** The address a phone can open: the configured test page (a temporary one from "Test on my phone" is renewed every minute), or this page itself when it is already on a public https address. */
async function phoneBase(base) {
  const { phone_url: set, at } = await fetch(`${base}config.json`, { cache: "no-store" }).then((r) => r.json()).catch(() => ({}));
  if (/^https:\/\//.test(set ?? "") && !(at && Date.now() - at > 180_000)) return set.replace(/\/?$/, "/");
  const own = new URL(base || "./", location.href);
  return own.protocol === "https:" && !/^(localhost|127\.|\[::1\])/.test(own.host) ? own.href : null;
}
/**
 * Fills `root` with the viewer. `entries` = the records of one product in products.json (one per size), `id` = the size to
 * start with, `base` = address of the folder with the models. `onShow` is told which size is shown.
 */
export async function mountViewer(root, { entries, id, lang = "en", base = "", onShow }) {
  const t = T[lang] ?? T.en, phone = await phoneBase(base);
  await import(new URL(`${base}vendor/model-viewer-4.4.0.min.js`, new URL("./", location.href)).href);
  root.replaceChildren(); root.classList.add("v3d"); root.dir = lang === "ar" ? "rtl" : "ltr";
  let now = entries.find((e) => e.id === id) ?? entries[0];
  const viewer = document.createElement("model-viewer");
  // ar-scale "fixed": the piece always has its real size; visitors can move and turn it but not resize it.
  for (const [k, v] of Object.entries({ "ar-modes": "webxr scene-viewer quick-look", "ar-scale": "fixed", "camera-controls": "", "touch-action": "pan-y", "shadow-intensity": "1", "shadow-softness": "0.8", exposure: "1", "environment-image": "neutral", "tone-mapping": "neutral", "camera-orbit": "15deg 76deg auto", "interaction-prompt": "none" })) viewer.setAttribute(k, v);
  viewer.id = "viewer";
  const button = el("button", "v3d-ar", t.ar); button.id = "ar"; button.type = "button"; button.slot = "ar-button"; // shown only on devices that can really start AR
  const bar = el("div", "v3d-bar"); bar.slot = "progress-bar"; viewer.append(button, bar);
  const sizes = el("div", "v3d-sizes"); sizes.role = "group"; sizes.setAttribute("aria-label", t.sizes);
  const size = el("p", "v3d-size"), status = el("p", "v3d-status"), how = el("p", "v3d-how"), note = el("p", "v3d-note"), qr = el("div", "v3d-qr");
  status.setAttribute("role", "status"); size.id = "size"; status.id = "status"; how.id = "how"; note.id = "note"; qr.id = "qr"; qr.hidden = true;
  root.append(viewer, sizes, size, status, how, qr, note);
  const isPhone = matchMedia("(pointer: coarse)").matches;

  async function help() {
    const can = now.ar && viewer.canActivateAR;
    how.textContent = !now.ar ? `${t.turn} ${t.ceiling}` : can ? t[now.placement] : isPhone ? `${t.turn} ${t.phoneNo}` : phone ? t.turn : `${t.turn} ${t.noPhone}`;
    qr.hidden = !now.ar || can || isPhone || !phone; if (qr.hidden) return;
    const { default: make } = await import(new URL(`${base}vendor/qrcode-generator-2.0.4.mjs`, new URL("./", location.href)).href);
    const link = `${phone}?p=${now.id}&lang=${lang}`, code = make(0, "M"); code.addData(link); code.make();
    const box = el("div", "v3d-code"); box.innerHTML = code.createSvgTag({ scalable: true, margin: 2 }); box.dataset.link = link; box.role = "img"; box.setAttribute("aria-label", link);
    const words = el("div"); words.append(el("strong", "", t.scan), el("p", "", t.scanHow)); qr.replaceChildren(box, words);
  }
  function show(e) {
    now = e;
    for (const b of sizes.children) b.setAttribute("aria-pressed", String(b.dataset.id === e.id));
    viewer.toggleAttribute("ar", e.ar); viewer.setAttribute("ar-placement", e.placement === "wall" ? "wall" : "floor"); // "floor" = any level surface, also a table
    viewer.setAttribute("ios-src", `${base}${e.usdz}`); viewer.alt = `${e.name}, ${t.size(e.size_cm)}`; viewer.src = `${base}${e.model}`;
    size.textContent = t.size(e.size_cm); bar.className = "v3d-bar"; bar.style.width = "0"; status.textContent = t.loading;
    note.textContent = [e.depth_from === "catalog" ? t.exactAll : t.exact, ...e.limits.map((l) => t.limits[l])].join(" ");
    qr.hidden = true; onShow?.(e);
  }
  if (entries.length > 1) for (const e of entries) { const b = el("button", "", `${e.size_cm.w} × ${e.size_cm.h}`); b.type = "button"; b.dataset.id = e.id; b.dir = "ltr"; b.onclick = () => show(e); sizes.append(b); }
  viewer.addEventListener("progress", (e) => { bar.style.width = `${e.detail.totalProgress * 100}%`; });
  viewer.addEventListener("load", () => { status.textContent = ""; bar.className = "v3d-bar done"; viewer.cameraOrbit = "15deg 76deg auto"; void help(); });
  viewer.addEventListener("error", () => { status.textContent = t.loadError; });
  viewer.addEventListener("ar-status", (e) => { status.textContent = e.detail.status === "failed" ? t.arError : e.detail.status === "object-placed" ? t.placed : ""; });
  show(now);
  return { show: (x) => { const e = entries.find((y) => y.id === x); if (e && e.id !== now.id) show(e); }, viewer };
}
