/** Arabic for the progress messages of the design and render jobs (the jobs write them in English). */
const AR: [RegExp, string][] = [
  [/^Reading your room/, "جاري قراءة الغرفة"],
  [/^Analysing the photo/, "جاري تحليل الصورة"],
  [/^Understanding your brief/, "جاري فهم طلبك"],
  [/^Finding real products/, "جاري البحث عن منتجات حقيقية"],
  [/^Planning the design/, "جاري تخطيط التصميم"],
  [/^Design plan ready/, "خطة التصميم جاهزة"],
  [/^Rendering the visualization/, "جاري تجهيز الصورة"],
  [/^Preparing the real product photos ?(.*)/, "جاري تجهيز صور المنتجات $1"],
  [/^Measuring your room.*/, "جاري قياس الغرفة"],
  [/^Placing every product at its real size/, "جاري وضع كل منتج بمقاسه الحقيقي"],
  [/^Changing only this part of the picture: (.*)/, "جاري تغيير هذا الجزء فقط: $1"],
  [/^Correcting (.*)/, "جاري تصحيح $1"],
  [/^Rendering a realistic photo.*/, "جاري رسم غرفتك بالمنتجات الحقيقية (ذكاء اصطناعي عبر الإنترنت)"],
  [/^Trying again for a better picture/, "محاولة أخرى لصورة أفضل"],
  [/^Checking the picture against the plan/, "جاري مراجعة الصورة على الخطة"],
  [/^Finishing the picture/, "جاري إنهاء الصورة"],
];
export function progressText(message: string | null | undefined, locale: string): string | null {
  if (!message) return null;
  if (locale !== "ar") return message;
  const m = AR.find(([re]) => re.test(message));
  return m ? message.replace(m[0], m[1]).trim() : message;
}
