/**
 * What the client reads in Arabic for texts the server writes in English (assistant replies, reasons, version notes),
 * and product kinds in both languages. Unknown sentences stay as they are. Product names are never translated.
 */
const ROLE_AR: Record<string, string> = {
  coffee_table: "ترابيزة قهوة", side_table: "ترابيزة جانبية", dining_table: "ترابيزة سفرة", console: "كونسول", counter: "كاونتر", pendant_light: "نجفة",
  wall_light: "أبليك", floor_lamp: "أباجورة أرضية", table_lamp: "أباجورة", lighting: "إضاءة", planter: "أصيص", fountain: "نافورة", sink: "حوض",
  mirror: "مراية", wall_art: "لوحة", seating: "كرسي", fireplace: "دفاية", decor: "ديكور", bathroom: "منتج حمام", kitchen: "منتج مطبخ", outdoor: "منتج خارجي", other: "منتج آخر", design: "التصميم",
};
export function roleName(role: string | null | undefined, locale: string): string {
  if (!role) return "";
  return locale === "ar" ? ROLE_AR[role.replace(/ /g, "_")] ?? role.replace(/_/g, " ") : role.replace(/_/g, " ");
}
const WORD_AR: Record<string, string> = {
  modern: "مودرن", minimalist: "بسيط", contemporary: "معاصر", organic: "عضوي", japandi: "جابندي", industrial: "صناعي", classic: "كلاسيك", luxury: "فخم",
  scandinavian: "اسكندنافي", boho: "بوهو", mediterranean: "متوسطي", rustic: "ريفي", architectural: "معماري", "warm modern": "مودرن دافئ",
  black: "أسود", white: "أبيض", grey: "رمادي", beige: "بيج", brown: "بني", gold: "ذهبي", green: "أخضر", terracotta: "تيراكوتا", natural: "طبيعي", blue: "أزرق", cream: "كريمي", walnut: "جوزي",
  wood: "خشب", oak: "بلوط", marble: "رخام", travertine: "ترافرتين", stone: "حجر", concrete: "خرسانة", metal: "معدن", brass: "نحاس", glass: "زجاج", ceramic: "سيراميك", fiberglass: "فايبر جلاس", terrazzo: "تيرازو", rattan: "راتان",
  "living room": "غرفة معيشة", bedroom: "غرفة نوم", bathroom: "حمام", kitchen: "مطبخ", "dining room": "غرفة سفرة", office: "مكتب", outdoor: "مساحة خارجية", entrance: "مدخل", other: "غرفة",
};
const words = (s: string) => s.split(", ").map((w) => WORD_AR[w] ?? w).join("، ");
/** A colour, material, style or room word in the client's language. */
export const wordName = (w: string, locale: string) => (locale === "ar" ? WORD_AR[w] ?? w : w);
const role = (r: string) => roleName(r, "ar");
type Rule = [RegExp, string | ((...m: string[]) => string)];
const AR: Rule[] = [
  [/Matches your preference for ([^.]+)\./g, (_, w) => `يناسب ذوقك: ${words(w!)}.`],
  [/Fits the ([a-z ]+) role within budget\./g, (_, r) => `${role(r!)} مناسبة لميزانيتك.`],
  [/^A (.+?) (living room|bedroom|bathroom|kitchen|dining room|office|outdoor|entrance|other) built around real pieces from the catalog(?:, favouring ([^.]+?))?(?: in ([^.]+?) tones)?\./, (_, s, r, m, c) => `${WORD_AR[r!]} بستايل ${words(s!)} من منتجات حقيقية في الكتالوج${m ? `، خامات: ${words(m)}` : ""}${c ? `، ألوان: ${words(c)}` : ""}.`],
  [/I selected (\d+) real catalog products( within your budget)?\./, (_, n, b) => `اخترت ${n} منتجات حقيقية من الكتالوج${b ? " في حدود ميزانيتك" : ""}.`],
  [/Working on your design: analysing the room, choosing real products and rendering the visualization\./, "جاري العمل على تصميمك: قراءة الغرفة واختيار منتجات حقيقية وتجهيز الصورة."],
  [/Creating a new version with your changes\. The previous design stays in history\./, "جاري عمل نسخة جديدة بتعديلاتك. التصميم السابق محفوظ في النسخ."],
  [/Please upload a photo of the room first, then tell me what you'd like\./, "ارفع صورة الغرفة أولًا، ثم قل لي ما تريده."],
  [/ ?The product list and total are updated; the picture still shows the previous version until you press “Update visualization”\./, " تم تحديث القائمة والإجمالي؛ الصورة تعرض النسخة السابقة حتى تضغط على زر تحديث الصورة."],
  [/Press “Update visualization” to see it; the other pieces stay where they are\./, "اضغط على زر تحديث الصورة لتراها؛ باقي القطع في مكانها."],
  [/There is no ([a-z ]+?) in this design to put it next to\./, (_, r) => `لا يوجد ${role(r!)} في هذا التصميم لوضعه بجانبه.`],
  [/There is no ([a-z ]+?) in this design yet\. Say “add a [a-z ]+” and I'll pick one from the catalog\./, (_, r) => `لا يوجد ${role(r!)} في هذا التصميم. اكتب «أضف ${role(r!)}» وسأختار واحدًا من الكتالوج.`],
  [/There is no ([a-z ]+?) in this design\./, (_, r) => `لا يوجد ${role(r!)} في هذا التصميم.`],
  [/I couldn't tell which product to remove\. Try naming it, e\.g\. “remove the coffee table”\./, "لم أعرف أي منتج تريد حذفه. اكتب اسمه، مثل «احذف ترابيزة القهوة»."],
  [/Which piece should I move\? Name it, e\.g\. “move the planter next to the window”\./, "أي قطعة أنقل؟ مثل «انقل الأصيص جنب الشباك»."],
  [/Where should it go\? For example [^.]+\./, "أين أضعها؟ مثل «جنب الشباك» أو «شمال» أو «في الركن»."],
  [/Which product should change\? Name it, e\.g\. “make the planter black”\./, "أي منتج أغيّر؟ اكتب اسمه، مثل «أصيص أسود»."],
  [/What would you like to add\? For example “add a floor lamp”\./, "ماذا تريد أن تضيف؟ مثل «أضف أباجورة أرضية»."],
  [/Which product should I change\? Name it, e\.g\. “replace the side table with a cheaper one”\./, "أي منتج أغيّر؟ مثل «بدّل الترابيزة الجانبية بأرخص»."],
  [/Which product do you mean\? Tap a product in the list to see its details\./, "أي منتج تقصد؟ اضغط على منتج في القائمة لترى تفاصيله."],
  [/No ([a-z ]+?) is available in the catalog( within your remaining budget)?\./, (_, r, b) => `لا يوجد ${role(r!)} في الكتالوج${b ? " في حدود المتبقي من ميزانيتك" : ""}.`],
  [/I couldn't find (a cheaper|a more premium|another) ([a-z ]+?) in the catalog\./, (_, k, r) => `لم أجد ${role(r!)} ${k === "a cheaper" ? "أرخص" : k === "another" ? "آخر" : "أفخم"} في الكتالوج.`],
  [/Here are alternatives for (.+)\. Tap one to swap it in\./, (_, n) => `هذه بدائل لـ ${n}. اضغط على واحد لاستبداله.`],
  [/Replaced (.+?) with (.+?)\.(?= |$)/, (_, a, b) => `تم استبدال ${a} بـ ${b}.`],
  [/^Removed (.+?)\.(?= |$)/, (_, n) => `تم حذف ${n}.`],
  [/^Added (.+?)\.(?= |$)/, (_, n) => `تمت إضافة ${n}.`],
  [/^Switched (.+?) to “(.+?)”\./, (_, n, v) => `تم تغيير ${n} إلى «${v}».`],
  [/^New design concept$/, "تصميم جديد"],
];
export function shownText(text: string | null | undefined, locale: string): string {
  if (!text) return "";
  return locale === "ar" ? AR.reduce((s, [re, to]) => (typeof to === "string" ? s.replace(re, to) : s.replace(re, to as (...a: string[]) => string)), text).trim() : text;
}

/** Example requests under the chat, about the products that are really in the design. */
export function chatExamples(roles: string[] | null, locale: string): string[] {
  const ar = locale === "ar";
  if (!roles)
    return ar
      ? ["ليفنج مودرن بترابيزة قهوة وأباجورة وزرعتين، ميزانية 80 ألف", "غرفة نوم هادية بترابيزة جانبية ونجفة، ميزانية 40 ألف", "حمام بحوض حجر ومراية وأبليك، ميزانية 40 ألف"]
      : ["Modern living room with a coffee table, a floor lamp and two planters, budget 80,000", "Calm bedroom with a side table and a pendant, budget 40,000", "Bathroom with a stone sink, a mirror and a wall light, budget 40,000"];
  const list = [...new Set(roles)], first = list[0], last = list.at(-1), missing = ["mirror", "floor_lamp", "planter", "side_table"].find((r) => !list.includes(r)), out: string[] = [];
  if (first) out.push(ar ? `بدّل ${roleName(first, "ar")} بأرخص` : `Replace the ${roleName(first, "en")} with a cheaper one`);
  if (missing) out.push(ar ? `أضف ${roleName(missing, "ar")}` : `Add a ${roleName(missing, "en")}`);
  if (last && last !== first) out.push(ar ? `وريني بدائل ${roleName(last, "ar")}` : `Show me alternatives for the ${roleName(last, "en")}`, ar ? `احذف ${roleName(last, "ar")}` : `Remove the ${roleName(last, "en")}`);
  return out;
}
