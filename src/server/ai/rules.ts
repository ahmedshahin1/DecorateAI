/**
 * Deterministic, keyword-based language understanding (English + Arabic).
 *
 * Used when no LLM is configured (zero-key mode) and as a safety net when
 * an LLM call fails. It is real logic, not a mock: it parses budgets,
 * styles, colours, materials, product roles and edit commands from text.
 */
import type { DesignBrief, DesignRole, Intent } from "./schemas";

/** One spelling for letters that people write in different ways (أباجورة = اباجوره, ترابيزة = طرابيزه). Keeps the length. */
export const plainAr = (s: string) => s.replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/طرابيز/g, "ترابيز");
const words = <T,>(list: [T, RegExp][]): [T, RegExp][] => list.map(([v, re]) => [v, new RegExp(plainAr(re.source), re.flags)]);

const ROLE_WORDS: [DesignRole, RegExp][] = words([
  ["coffee_table", /coffee\s*table|centre\s*table|center\s*table|(?:طاولة|طاولتين|ترابيزة|ترابيزتين)\s*(?:قهوة|وسط)/i],
  ["side_table", /side\s*table|end\s*table|طاولة\s*جانبية|ترابيزة\s*جانبية|(?:طاولتين|ترابيزتين)\s*(?:جانبيتين|جانبية|صغيرتين)|طاولات\s*جانبية|كومود(?:ين)?/i],
  ["dining_table", /dining\s*table|سفرة|ترابيزة\s*(?:سفرة|أكل)|طاولة\s*طعام/i],
  ["console", /console|كونسول/i],
  ["counter", /counter|كاونتر/i],
  ["pendant_light", /pendant(?:\s*(?:light|lamp)(?:ing|s)?)?|chandelier|ceiling\s*light|نجفتين|نجفة|ثريا|معلق/i],
  ["wall_light", /wall\s*light|sconce|أبليك|ابليك|إضاءة\s*حائط/i],
  ["floor_lamp", /floor\s*lamp|stand(?:ing)?\s*lamp|(?:أباجورة|أباجورتين)\s*(?:أرضية|أرضيتين|طويلة|واقفة)|لمبدير/i],
  ["table_lamp", /table\s*lamp|desk\s*lamp|\blamp\b|أباجور|لمبة\s*مكتب/i],
  ["lighting", /lighting|lights?\b|إضاءة|اضاءة/i],
  ["planter", /plant(?:er)?s?|pots?\b|greenery|زرع|نبات|أصيصين|اصيصين|أصيص|اصيص|قصريتين|قصرية|بلانتر/i],
  ["fountain", /fountain|نافورة/i],
  ["sink", /sink|basin|vanity|حوض|مغسلة/i],
  ["mirror", /mirror|مرآة|مرايتين|مراية|مرايا/i],
  ["wall_art", /wall\s*art|painting|artwork|لوحتين|لوحة|لوحات/i],
  ["seating", /sofa|couch|chair|bench|stool|seat(?:ing)?|كنبتين|كنبة|كرسيين|كرسي|كراسي|بنش|مقعد/i],
  ["fireplace", /fireplace|مدفأة|دفاية/i],
  ["decor", /decor|accessor|vase|accent|ديكور|إكسسوار|اكسسوار|فازة/i],
]);

const STYLE_WORDS: [string, RegExp][] = words([
  ["modern", /modern|مودرن|حديث/i],
  ["minimalist", /minimal|بسيط|مينيمال/i],
  ["contemporary", /contemporary|معاصر/i],
  ["organic", /organic|natural\s*style|عضوي/i],
  ["japandi", /japandi|جابندي/i],
  ["industrial", /industrial|صناعي/i],
  ["classic", /classic|كلاسيك/i],
  ["luxury", /luxur|premium|فخم|فاخر/i],
  ["scandinavian", /scandi|اسكندنافي/i],
  ["boho", /boho|بوهو/i],
  ["mediterranean", /mediterranean|متوسطي/i],
  ["rustic", /rustic|ريفي/i],
  ["architectural", /architectural|sculptural|معماري/i],
]);

const COLOR_WORDS: [string, RegExp][] = words([
  ["black", /black|أسود|اسود/i], ["white", /white|أبيض|ابيض/i], ["grey", /gr[ae]y|رمادي/i], ["beige", /beige|بيج/i],
  ["brown", /brown|بني/i], ["gold", /gold|ذهبي/i], ["green", /green|olive|أخضر|اخضر|زيتي/i], ["terracotta", /terracotta|تيراكوتا/i],
  ["natural", /natural|طبيعي/i], ["blue", /blue|أزرق|ازرق/i], ["cream", /cream|ivory|كريمي/i], ["walnut", /walnut|جوزي/i],
]);

const MATERIAL_WORDS: [string, RegExp][] = words([
  ["wood", /wood|wooden|خشب/i], ["walnut", /walnut|جوز/i], ["oak", /\boak\b|بلوط/i], ["marble", /marble|رخام/i],
  ["travertine", /travertine|ترافرتين/i], ["stone", /stone|حجر/i], ["concrete", /concrete|cement|خرسان|أسمنت|اسمنت/i],
  ["metal", /metal|steel|iron|معدن|حديد/i], ["brass", /brass|نحاس/i], ["glass", /glass|زجاج/i], ["ceramic", /ceramic|سيراميك|فخار/i],
  ["fiberglass", /fib(?:er|re)\s*glass|فايبر/i], ["terrazzo", /terrazzo|تيرازو/i], ["rattan", /rattan|خيزران|راتان/i],
]);

const ROOM_WORDS: [DesignBrief["room_type"], RegExp][] = words([
  ["bathroom", /bath(?:room)?|toilet|حمام/i], ["bedroom", /bed\s*room|bedroom|غرفة\s*نوم|اوضة\s*نوم|أوضة\s*نوم/i],
  ["kitchen", /kitchen|مطبخ/i], ["dining_room", /dining\s*room|غرفة\s*طعام|سفرة/i], ["office", /office|study|مكتب/i],
  ["outdoor", /outdoor|garden|terrace|balcony|roof|patio|حديقة|جنينة|تراس|بلكونة|سطح|روف/i],
  ["entrance", /entrance|entry|foyer|hall|مدخل|ريسبشن/i], ["living_room", /living|lounge|salon|reception|معيشة|صالة|صالون|ليفينج|ليفنج|انتريه/i],
]);

const toWestern = (s: string) => s.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));

/** Extracts a budget like "under 5,000", "budget 3k", "حدود 20 ألف". Returns MAJOR units. */
export function parseBudget(text: string): number | null {
  const t = toWestern(text).replace(/,(?=\d{3})/g, "").replace(/٬/g, "");
  const re = /(?:budget|under|below|max(?:imum)?|less than|up to|within|ميزانية|ميزانيه|حدود|أقل من|اقل من|تحت|لحد|بحد أقصى)\s*(?:of|is|to|:|=)?\s*(?:\$|usd|egp|e£|جنيه|دولار)?\s*(\d+(?:\.\d+)?)\s*(k|thousand|ألف|الف|آلاف|m|million|مليون)?/i;
  const m = t.match(re) ?? t.match(/(\d+(?:\.\d+)?)\s*(k|thousand|ألف|الف|آلاف)?\s*(?:\$|usd|egp|e£|جنيه|دولار|dollars?|pounds?)/i);
  if (!m) return null;
  let n = Number(m[1]);
  const mult = (m[2] ?? "").toLowerCase();
  if (/^(k|thousand|ألف|الف|آلاف)$/.test(mult)) n *= 1000;
  if (/^(m|million|مليون)$/.test(mult)) n *= 1_000_000;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Drops the Arabic definite article so "الترابيزة الجانبية" matches "ترابيزة جانبية". */
const normAr = (text: string) => plainAr(text).replace(/(^|[\s\u060C,.])ال(?=[\u0621-\u064A]{2})/g, "$1");
const pick = <T,>(text: string, list: [T, RegExp][]) => {
  const n = normAr(text);
  return list.filter(([, re]) => re.test(plainAr(text)) || re.test(n)).map(([v]) => v);
};

const COUNT_WORDS: [number, string][] = [
  [2, "two|(?:a\\s+)?pair\\s+of|(?:a\\s+)?couple\\s+of|both|اتنين|إتنين|اثنين|زوج(?:\\s+من)?"], [3, "three|تلاتة|تلات|ثلاثة|ثلاث"], [4, "four|أربعة|اربعة|أربع|اربع"],
  [5, "five|خمسة|خمس"], [6, "six|ستة|ست"],
].map(([n, w]) => [n as number, plainAr(w as string)]);
const MAX_QUANTITY = 6;
/**
 * The products named in a request, with quantities: "two black side tables, a floor lamp" → side_table 2, floor_lamp 1.
 * Every phrase counts once, for its most specific product ("floor lamp" is not also a table lamp, "pendant light" is
 * not also general lighting). Arabic dual forms (كرسيين, طاولتين) mean two. No number = one.
 */
export function parseItems(text: string): { role: DesignRole; quantity: number }[] {
  let t = ` ${normAr(toWestern(text))} `;
  const found = new Map<DesignRole, { quantity: number; at: number }>();
  for (const [role, re] of ROLE_WORDS) {
    const g = new RegExp(re.source, "gi");
    t = t.replace(g, (m, ...rest) => {
      const at = rest.find((x) => typeof x === "number") as number;
      const before = t.slice(Math.max(0, at - 40), at);
      // Two of something is an ending in Arabic (زرعتين, اباجورتين); the word may go on after the matched part.
      const word = m + (t.slice(at + m.length).match(/^[\u0621-\u064A]*/)?.[0] ?? "");
      let n = /(?:تين|يين|صين|دين|كين)(?:\s|$)/.test(word) ? 2 : 1;
      const num = before.match(/(?:^|[^\d.,])(\d{1,2})\s+(?:[^\s\d,.;،]+\s+){0,2}$/);
      if (num && Number(num[1]) >= 1) n = Number(num[1]);
      else for (const [k, w] of COUNT_WORDS) if (new RegExp(`(?:^|\\s)(?:${w})\\s+(?:(?!and\\s|و)[^\\s\\d,.;،]+\\s+){0,2}$`, "i").test(before)) n = k;
      const old = found.get(role);
      found.set(role, { quantity: Math.min(MAX_QUANTITY, Math.max(old?.quantity ?? 0, n)), at: Math.min(old?.at ?? Infinity, at) });
      return "\u0001".repeat(m.length); // same length: positions stay valid, and the phrase cannot match another role
    });
  }
  return [...found.entries()].sort((a, b) => a[1].at - b[1].at).map(([role, v]) => ({ role, quantity: v.quantity }));
}

export function rulesBrief(text: string, defaults: { room_type?: string | null }): DesignBrief {
  const items = parseItems(text);
  const roles = items.map((i) => i.role);
  const negated = new Set<DesignRole>();
  for (const [role, re] of ROLE_WORDS) {
    const m = plainAr(text).match(new RegExp(`(?:no|without|except|exclude|remove|بدون|من غير|ماعدا|ما عدا)\\s+(?:the\\s+|a\\s+|any\\s+)?(?:${re.source})`, "i"));
    if (m) negated.add(role);
  }
  const room = pick(text, ROOM_WORDS)[0] ?? (defaults.room_type as DesignBrief["room_type"]) ?? "living_room";
  return {
    room_type: room,
    styles: pick(text, STYLE_WORDS),
    colors: pick(text, COLOR_WORDS),
    materials: pick(text, MATERIAL_WORDS),
    include_roles: roles.filter((r) => !negated.has(r)),
    exclude_roles: [...negated],
    quantities: Object.fromEntries(items.filter((i) => i.quantity > 1).map((i) => [i.role, i.quantity])),
    budget_max: parseBudget(text),
    budget_min: null,
    preserve_architecture: true,
    notes: "",
    clarification_questions: [],
  };
}

const PLACE_WORDS: [NonNullable<Intent["move_to"]>, RegExp][] = [
  ["window", /window|شباك|نافذة|نافذه|الشبابيك/i], ["door", /\bdoor\b|entrance|الباب|باب/i], ["corner", /corner|ركن|زاوية|زاويه/i],
  ["center", /cent(?:er|re)|middle|النص\b|في النص|الوسط|المنتصف/i], ["left", /\bleft\b|شمال|يسار/i], ["right", /\bright\b|يمين/i],
  ["front", /closer|forward|to the front|قدام|للأمام|للامام|أقرب|اقرب/i], ["back", /\bback\b|backward|further|against the wall|ورا|للخلف|الحيطة|الحائط|الجدار/i],
];
const MOVE_WORDS = /\b(?:move|shift|slide|bring|relocate|reposition)\b|انقل|حرك|حرّك|زق|قرب|قرّب|ابعد|أبعد/i;
const NEAR_WORDS = /next to|beside|near|\bby the\b|close to|above|over|on top of|\bto the\b|جنب|جانب|بجوار|بجانب|قريب من|عند|فوق/i;
/** "Move the planter next to the window", "put the lamp beside the coffee table", "انقل الأصيص جنب الشباك". */
export function parseMove(text: string): { role: DesignRole | null; to: NonNullable<Intent["move_to"]>; near: DesignRole | null } | null {
  const verb = MOVE_WORDS.test(text), put = /\b(?:put|place|set|stand|hang)\s+(?:the|my|both|those|that|this)\b|(?:حط|ضع|خلي)\s+(?:ال)/i.test(text);
  if (!verb && !put) return null;
  const roles = parseItems(text.replace(/coffee corner/gi, "")).map((i) => i.role);
  const words = text.replace(/coffee table|centre table|center table|طاولة وسط|ترابيزة وسط/gi, " ");
  // Another named product is the goal ("next to the coffee table"), else a part of the room.
  if (roles.length > 1 && NEAR_WORDS.test(text)) return { role: roles[0]!, to: "near", near: roles[1]! };
  const to = PLACE_WORDS.find(([, re]) => re.test(words))?.[0];
  return to ? { role: roles[0] ?? null, to, near: null } : null;
}

export function rulesIntent(text: string, hasDesign: boolean): Intent {
  const t = text.trim();
  const role = pick(t, ROLE_WORDS)[0] ?? null;
  const cheaper = /cheap|less expensive|lower price|budget|أرخص|ارخص|أقل سعر|اقل سعر|سعر أقل/i.test(t);
  const premium = /premium|expensive|luxur|high[- ]end|better quality|أغلى|اغلى|أفخم|افخم|فاخر/i.test(t);
  const base: Intent = { action: "GENERATE_DESIGN", target_role: role, target_text: null, price_direction: cheaper ? "cheaper" : premium ? "premium" : "any", budget_max: parseBudget(t), variant_hint: null, style: pick(t, STYLE_WORDS)[0] ?? null, move_to: null, near_role: null };
  if (!hasDesign) return base;
  const move = parseMove(t);
  if (move) return { ...base, action: "MOVE_PRODUCT", target_role: move.role, move_to: move.to, near_role: move.near };
  const colorOrMaterial = pick(t, COLOR_WORDS)[0] ?? pick(t, MATERIAL_WORDS)[0] ?? null;
  const sizeHint = t.match(/\b(?:size|H|height|bigger|smaller|larger|taller)\b.*$/i)?.[0] ?? null;

  if (/regenerate|re-?render|update (?:the )?(?:image|visual)|redo|أعد التوليد|اعد التوليد|حدث الصورة|حدّث الصورة/i.test(t) && !role)
    return { ...base, action: "REGENERATE_DESIGN" };
  if (/only (?:the )?(?:area|corner|region|part)|just (?:that|this) (?:area|corner|part)|هذا الجزء|الركن ده/i.test(t)) return { ...base, action: "REGENERATE_REGION" };
  if (/(?:how much|price|cost|dimensions?|size of|what is|tell me about|material of|بكام|سعر|مقاس|أبعاد|ابعاد|خامة)/i.test(t) && /\?|؟|how|what|بكام|ايه|إيه/i.test(t) && role)
    return { ...base, action: "ASK_PRODUCT_QUESTION" };
  if (/remove|delete|get rid|without the|شيل|احذف|إحذف|امسح|بدون ال/i.test(t) && role) return { ...base, action: "REMOVE_PRODUCT" };
  if (/(?:add|include|put|i want a|i need a|ضيف|أضف|اضف|حط|عايز|محتاج)/i.test(t) && role && !/replace|change|swap|غير|بدل|استبدل/i.test(t))
    return { ...base, action: "ADD_PRODUCT" };
  if (/variant|colou?r|finish|size|black|white|بلون|اللون|مقاس|لون/i.test(t) && role && !cheaper && !premium && !/another brand|different (?:product|one)/i.test(t))
    return { ...base, action: "CHANGE_VARIANT", variant_hint: colorOrMaterial ?? sizeHint };
  if (/alternative|options|show me|other choices|بدائل|اختيارات|وريني|ورّيني/i.test(t)) return { ...base, action: "REQUEST_ALTERNATIVES" };
  if (/replace|swap|change|another|different|instead|غير|غيّر|بدل|استبدل|تاني|غيره/i.test(t) && role) return { ...base, action: "REPLACE_PRODUCT" };
  if ((cheaper || premium) && role) return { ...base, action: "REPLACE_PRODUCT" };
  if (base.budget_max !== null || /reduce (?:the )?(?:total|budget)|lower (?:the )?(?:total|budget)|قلل الميزانية|قلل التكلفة/i.test(t))
    return { ...base, action: "CHANGE_BUDGET" };
  if (base.style || /more (?:modern|cozy|warm|luxur|minimal)|style|ستايل|طابع/i.test(t)) return { ...base, action: "CHANGE_STYLE" };
  return { ...base, action: "REGENERATE_DESIGN" };
}

/** Default roles per room type, in priority order, when the user does not name products. */
export const DEFAULT_ROLES: Record<string, DesignRole[]> = {
  living_room: ["coffee_table", "side_table", "pendant_light", "floor_lamp", "planter", "wall_art", "decor"],
  bedroom: ["side_table", "table_lamp", "pendant_light", "planter", "wall_art", "mirror"],
  bathroom: ["sink", "mirror", "wall_light", "planter", "decor"],
  kitchen: ["pendant_light", "counter", "planter", "decor"],
  dining_room: ["dining_table", "pendant_light", "console", "planter", "wall_art"],
  office: ["side_table", "table_lamp", "pendant_light", "planter", "wall_art"],
  entrance: ["console", "mirror", "wall_light", "planter", "decor"],
  outdoor: ["planter", "fountain", "seating", "side_table", "wall_light"],
  commercial: ["planter", "pendant_light", "seating", "coffee_table", "wall_art"],
  hotel: ["planter", "pendant_light", "coffee_table", "seating", "fountain"],
  retail: ["planter", "pendant_light", "console", "wall_art"],
  other: ["planter", "coffee_table", "pendant_light", "decor"],
};
