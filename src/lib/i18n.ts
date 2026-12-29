/**
 * Arabic + English UI strings. Add a key to `en` first; `ar` must match
 * (enforced by the type). Product data is localised separately (name_ar).
 */
export const LOCALES = ["en", "ar"] as const;
export type Locale = (typeof LOCALES)[number];
export const isLocale = (x: string): x is Locale => (LOCALES as readonly string[]).includes(x);
export const dirOf = (l: Locale) => (l === "ar" ? "rtl" : "ltr");

const en = {
  nav: { projects: "Projects", account: "Account", catalog: "Catalog", merchant: "Merchant", admin: "Admin", assets: "3-D Assets", settings: "Settings", signIn: "Sign in", signUp: "Get started", signOut: "Sign out", language: "العربية" },
  landing: {
    eyebrow: "AI interior design · real products",
    title: "Design your space with pieces you can actually buy.",
    subtitle: "Upload a photo of your room, describe what you want, and get a design built only from real catalog products — with real prices and a live total.",
    cta: "Start a design",
    secondary: "Browse the catalog",
    howTitle: "How it works",
    how: [
      ["Upload your room", "A photo from your phone is enough. Your photos stay private."],
      ["Describe the look", "Style, colours, budget — in Arabic or English, in your own words."],
      ["Get a shoppable design", "Every recommended piece is a real product with a real price and link."],
      ["Refine by chatting", "“Cheaper side table”, “black planter”, “remove the lamp” — every change is saved as a version."],
    ],
    forTitle: "Built for",
    for: [
      ["Homeowners", "See ideas in your own room and know the cost before you buy."],
      ["Interior designers", "Organise client projects, compare versions and share proposals."],
      ["Furniture brands", "Put your catalog in front of people who are actively furnishing."],
    ],
    pricingTitle: "Pricing",
    pricingBody: "The pilot is free while we validate with our first merchants. Paid plans for customers, designers and merchants will be announced later.",
    faqTitle: "Questions",
    faq: [
      ["Are the products real?", "Yes. Recommendations only come from products in the platform catalog, imported from the merchant's official store, with their published prices."],
      ["Is the picture exact?", "No. The visualization is a concept. Products are approximated by AI; sizes, colours and placement are indicative, not engineering-accurate."],
      ["Who can see my photos?", "Only you, unless you create a share link. You can revoke links and delete images at any time."],
    ],
  },
  auth: { inviteCode: "Invitation code", testOnly: "This is a private test. You need an invitation code to open an account.", invite: "This invitation code is not valid.", email: "Email", password: "Password", name: "Your name", accountType: "I am a", customer: "Homeowner", designer: "Interior designer", merchant: "Furniture brand", signInTitle: "Welcome back", signUpTitle: "Create your account", submitIn: "Sign in", submitUp: "Create account", noAccount: "No account yet?", haveAccount: "Already have an account?", invalid: "Email or password is incorrect.", exists: "An account with this email already exists.", weak: "Use at least 8 characters for your password." },
  projects: { title: "Your projects", new: "New design project", name: "Project name", client: "Client name (optional)", room: "First room name", roomType: "Room type", budget: "Budget (optional)", currency: "Currency", create: "Create and open", empty: "No projects yet. Create your first one.", rooms: "Rooms", addRoom: "Add room", open: "Open", currencyNote: "Prices are shown in the currency the merchant publishes. No automatic conversion." },
  roomTypes: { living_room: "Living room", bedroom: "Bedroom", bathroom: "Bathroom", kitchen: "Kitchen", dining_room: "Dining room", office: "Office", entrance: "Entrance", outdoor: "Outdoor / terrace", commercial: "Commercial", hotel: "Hotel", retail: "Retail", other: "Other" },
  ws: {
    upload: "Upload room photo", replacePhoto: "Change photo", uploading: "Uploading…", chatPlaceholder: "Describe your design, or ask for a change…", send: "Send",
    products: "Products", budget: "Budget", versions: "Versions", design: "Design", chat: "Assistant", subtotal: "Products subtotal", total: "Estimated total",
    deliveryUnknown: "Delivery: not published", taxesUnknown: "Taxes: not published", remaining: "Remaining", overBudget: "Over budget by", budgetLabel: "Your budget",
    noBudget: "No budget set", sameList: "The same list, other products:", bestValue: "Best value", view3d: "3-D / AR", replace: "Replace", cheaper: "Cheaper", premium: "Premium", remove: "Remove", variant: "Option", view: "View in store", qty: "Qty",
    before: "Before", after: "After", compare: "Compare", updateVisual: "Update visualization", staleImage: "The picture shows the previous product selection. Update the visualization to see the changes.",
    meshReady: "3-D ready", generatingImage: "Rendering the visualization…", failedImage: "The visualization failed. Your products are saved; you can try again.", noImage: "No visualization yet.",
    conceptNote: "Concept visualization — products are approximated by AI; sizes, colours and placement are indicative. Anything not in your product list (e.g. a sofa) is illustration only and not for sale.",
    textOnly: "Keyless preview mode: this image was generated from text only — your room photo was NOT used. Add a free Pollinations key to render inside your real room.",
    demo: "DEMO output — not an AI render.", roomEdit: "AI concept of your room (illustrative furniture)", realProducts: "Your room with the real products from the list", blendedBy: "lighting blended by", notBlended: "product photos placed (AI blending unavailable right now)", sceneRefined: "2D Preview — product photos placed and refined by the local AI (not 3-D)", render3d: "3-D render — each catalog product is a 3-D model reconstructed from the merchant's photo, lit and shadowed in your room", render3dNote: "Every piece is a 3-D model of the catalog product, scaled to its catalog size and placed with your photo's camera. Sides hidden in the merchant's photos are inferred (round pieces by symmetry). Room scale and light are estimated from the photo.", basicPreview: "2D Preview — product photos placed, not a 3-D render", model3d: "3-D model", verticesFaces: "vertices / faces", rotate3d: "Rotate in 3-D", sceneNote: "Catalog products keep the merchant's own photo pixels (relit to the room). Parts hidden in a product photo may be estimated. Sizes are the catalog sizes; room scale and angles are approximate.", redrawnBy: "scene redrawn from the real product photos by", notInPicture: "Not in picture — no usable product photo", productsNote: "These are the merchant's own product photos placed in your photo at their real sizes. Position and angle are approximate.", renderProducts: "Show real products", save: "Save product", unsave: "Remove from saved", deletePhoto: "Delete photo", deletePhotoConfirm: "Delete this room photo permanently? Designs keep their product lists.", share: "Share", shareCopied: "Share link copied", revoke: "Revoke", alternatives: "Alternatives", addProduct: "Add product", search: "Search catalog",
    credits: "credits left this month", start: "Upload a photo of your room, then tell me the style and budget you have in mind.", describe: "Your room is ready. Tell me the style, the budget and the pieces you want.", empty: "Your design will appear here.", unknownPrice: "Price unknown",
    warnings: "Notes", planner: "Planner", image: "Image", job: "Working", close: "Close", select: "Select", current: "current", restore: "Open",
    placement: "Placement details", placed: "placed", sizeUsed: "size used", sizeCatalog: "catalog size", sizeTypical: "typical size (catalog has none)", fitConfidence: "fit confidence",
    photoIsolated: "clean product photo", photoScene: "isolated from a styled photo", photoMulti: "one piece taken from a photo of several", photoSet: "set kept together", photoUnverified: "photo not verified",
    ambiguousPhoto: "photo is ambiguous",
    noAlternatives: "No other product of this type can be shown in your room yet (only products with a clean catalog photo are offered).",
    noCheaper: "This is already the cheapest product of this type that can be shown in your room.", noPremium: "This is already the most expensive product of this type that can be shown in your room.",
    roomChangedNote: "Warning: the AI changed your room — it added things that are not in your product list or changed the walls or camera. Only the products in the list are real. Render again, or use another image service in Settings → Online AI.",
    aiPhotoBtn: "Create AI photo", tryAnother: "Try another look", aiPhoto: "AI photo", aiPhotoNote: "Your own room photo with the merchant's real product photos, at their catalog sizes and quantities. The room and the products are shown exactly as photographed; shadows and lighting are approximate.", lightApplied: "AI lighting added around the products", lightNotApplied: "Lighting: local shading only", aiRendered: "realistic AI render", checkedCount: "checked: {n} of {of} pieces correct", notChecked: "AI picture, not checked automatically", stateShown: "In the picture", stateUnchecked: "In the picture, please check", stateWrong: "Does not look right in the picture", aiRenderedNote: "The AI draws each product from its catalog photo, at the place and size planned for your room. Check small details on the product page.",
    render3dTitle: "Optional: builds 3-D models of the products on this computer (needs the local 3-D engine, about 4.7 GB).",
    advanced: "Advanced", render3dBtn: "3-D render", preview2d: "2D Preview", preview2dTitle: "A quick flat preview: product photos placed on your photo, not a 3-D render.",
    render3dFailed: "No 3-D render", render3dFailedNote: "No 2-D picture was substituted. Check the local AI engine, or choose 2D Preview explicitly.", openSettings: "Open Settings",
    editIn3d: "Arrange in 3-D", exports: "Export", exportPng: "Picture (PNG)", exportJpeg: "Picture (JPEG)", exportBeforeAfter: "Before / after", exportCsv: "Product list (CSV)", exportQuote: "Quote (PDF)", exported: "Saved",
    edPick: "Select a piece…", edGlb: "Export 3-D scene (GLB)", edSave: "Save layout", edSaving: "Saving…", edUndo: "Undo", edRedo: "Redo", edRotL: "⟲ 15°", edRotR: "⟳ 15°", edDup: "Duplicate", edDel: "Delete", edClose: "Close editor",
    edHint: "Click a piece to select it, drag it across the floor (wall pieces slide along the wall). R rotates, Delete removes, Ctrl+Z / Ctrl+Y undo and redo. Duplicating or deleting changes the quantity and the budget. Save, then render in 3-D for the final picture.",
    edOverlap: "Overlapping", edOutside: "Outside the room", edNoSel: "Nothing selected", edSaved: "Layout saved as a new version — render in 3-D to update the picture.", edPieces: "pieces",
    edUnavailable: "Arrange in 3-D needs a 3-D render of this design first.", roomScale: "Room scale", sizeSaved: "Saved. The next picture uses it.", cameraMeasured: "measured by you", cameraDepth: "estimated by the depth model", cameraReference: "estimated from the wall / door height", cameraAssumed: "estimated (typical camera height)", debugView: "Debug view",
  },
  catalog: { title: "Catalog", search: "Search products", all: "All categories", from: "from", variants: "options", results: "products", view3d: "View in 3D", in3d: "3D / AR", only3d: "Only with 3D / AR", sizes: "Size and price", photos: "Photos", shop: "Open in the store", back: "← All products", no3d: "No 3D view yet. A piece gets one only after its 3D model was checked against its photo and its catalog size.", no3dSize: "This size has no 3D view yet. Choose a size marked “3D / AR”.", source: "Imported from the merchant's official store.", sourceCsv: "Shaheen Farouk Designs approved price list (CSV) — prices exactly as listed." },
  merchant: { title: "Merchant dashboard", products: "Products", imports: "Catalog imports", analytics: "Analytics (last 30 days)", sync: "Sync from store now", none: "You are not a member of any merchant organization.", status: "Status" },
  admin: { title: "Platform admin", jobs: "Generation jobs", users: "Users", merchants: "Merchants", usage: "Credits used this month", assign: "Assign plan", approve: "Approve", suspend: "Suspend" },
  share: { title: "Shared design", revoked: "This link is no longer available." },
  common: { save: "Save", cancel: "Cancel", back: "Back", error: "Something went wrong.", loading: "Loading…" },
};

type Dict = typeof en;
type DeepString<T> = { [K in keyof T]: T[K] extends string ? string : T[K] extends readonly (readonly string[])[] ? string[][] : DeepString<T[K]> };

const ar: DeepString<Dict> = {
  nav: { projects: "مشاريعي", account: "حسابي", catalog: "المنتجات", merchant: "التاجر", admin: "الإدارة", assets: "الأصول ثلاثية الأبعاد", settings: "الإعدادات", signIn: "تسجيل الدخول", signUp: "ابدأ الآن", signOut: "تسجيل الخروج", language: "English" },
  landing: {
    eyebrow: "تصميم داخلي بالذكاء الاصطناعي · منتجات حقيقية",
    title: "صمّم مساحتك بقطع يمكنك شراؤها فعلاً.",
    subtitle: "ارفع صورة غرفتك، صِف ما تريده، واحصل على تصميم مبني فقط من منتجات حقيقية — بأسعار حقيقية وإجمالي مباشر.",
    cta: "ابدأ التصميم",
    secondary: "تصفح المنتجات",
    howTitle: "كيف يعمل",
    how: [
      ["ارفع صورة الغرفة", "صورة من هاتفك تكفي. صورك تبقى خاصة."],
      ["صِف الشكل المطلوب", "الطابع والألوان والميزانية — بالعربية أو الإنجليزية وبكلماتك."],
      ["احصل على تصميم قابل للشراء", "كل قطعة مقترحة منتج حقيقي بسعر ورابط حقيقي."],
      ["عدّل بالمحادثة", "«طاولة جانبية أرخص»، «أصيص أسود»، «احذف الأباجورة» — كل تعديل يُحفظ كنسخة."],
    ],
    forTitle: "مصمم لـ",
    for: [
      ["أصحاب المنازل", "شاهد الأفكار في غرفتك واعرف التكلفة قبل الشراء."],
      ["مصممي الديكور", "نظّم مشاريع العملاء وقارن النسخ وشارك المقترحات."],
      ["علامات الأثاث", "اعرض منتجاتك لمن يفرش منزله الآن."],
    ],
    pricingTitle: "الأسعار",
    pricingBody: "النسخة التجريبية مجانية أثناء التحقق مع أول التجار. سيتم الإعلان عن الباقات المدفوعة لاحقاً.",
    faqTitle: "أسئلة",
    faq: [
      ["هل المنتجات حقيقية؟", "نعم. الاقتراحات تأتي فقط من منتجات كتالوج المنصة المستوردة من المتجر الرسمي للتاجر بأسعارها المنشورة."],
      ["هل الصورة دقيقة؟", "لا. الصورة تصور مبدئي. المنتجات تقريبية، والمقاسات والألوان والأماكن استرشادية وليست هندسية."],
      ["من يرى صوري؟", "أنت فقط، إلا إذا أنشأت رابط مشاركة. يمكنك إلغاء الروابط وحذف الصور في أي وقت."],
    ],
  },
  auth: { inviteCode: "كود الدعوة", testOnly: "هذه نسخة تجريبية خاصة. تحتاج إلى كود دعوة لفتح حساب.", invite: "كود الدعوة غير صحيح.", email: "البريد الإلكتروني", password: "كلمة المرور", name: "الاسم", accountType: "أنا", customer: "صاحب منزل", designer: "مصمم ديكور", merchant: "علامة أثاث", signInTitle: "مرحباً بعودتك", signUpTitle: "أنشئ حسابك", submitIn: "دخول", submitUp: "إنشاء الحساب", noAccount: "ليس لديك حساب؟", haveAccount: "لديك حساب بالفعل؟", invalid: "البريد أو كلمة المرور غير صحيحة.", exists: "يوجد حساب بهذا البريد بالفعل.", weak: "استخدم ٨ أحرف على الأقل لكلمة المرور." },
  projects: { title: "مشاريعك", new: "مشروع تصميم جديد", name: "اسم المشروع", client: "اسم العميل (اختياري)", room: "اسم أول غرفة", roomType: "نوع الغرفة", budget: "الميزانية (اختياري)", currency: "العملة", create: "إنشاء وفتح", empty: "لا توجد مشاريع بعد. أنشئ أول مشروع.", rooms: "الغرف", addRoom: "إضافة غرفة", open: "فتح", currencyNote: "الأسعار تظهر بالعملة التي ينشرها التاجر، بدون تحويل تلقائي." },
  roomTypes: { living_room: "غرفة معيشة", bedroom: "غرفة نوم", bathroom: "حمام", kitchen: "مطبخ", dining_room: "غرفة طعام", office: "مكتب", entrance: "مدخل", outdoor: "خارجي / تراس", commercial: "تجاري", hotel: "فندق", retail: "محل", other: "أخرى" },
  ws: {
    upload: "ارفع صورة الغرفة", replacePhoto: "تغيير الصورة", uploading: "جارٍ الرفع…", chatPlaceholder: "صِف التصميم أو اطلب تعديلاً…", send: "إرسال",
    products: "المنتجات", budget: "الميزانية", versions: "النسخ", design: "التصميم", chat: "المساعد", subtotal: "إجمالي المنتجات", total: "الإجمالي التقديري",
    deliveryUnknown: "التوصيل: غير منشور", taxesUnknown: "الضرائب: غير منشورة", remaining: "المتبقي", overBudget: "تجاوز الميزانية بـ", budgetLabel: "ميزانيتك",
    noBudget: "لم تُحدد ميزانية", sameList: "نفس القائمة بمنتجات تانية:", bestValue: "أوفر سعر", view3d: "ثلاثي الأبعاد / AR", replace: "استبدال", cheaper: "أرخص", premium: "أفخم", remove: "حذف", variant: "الاختيار", view: "عرض في المتجر", qty: "الكمية",
    before: "قبل", after: "بعد", compare: "مقارنة", updateVisual: "تحديث الصورة", staleImage: "الصورة تعرض الاختيار السابق للمنتجات. حدّث الصورة لرؤية التغييرات.",
    meshReady: "جاهز ثلاثي الأبعاد", generatingImage: "جارٍ إنشاء الصورة…", failedImage: "فشل إنشاء الصورة. منتجاتك محفوظة ويمكنك المحاولة مجدداً.", noImage: "لا توجد صورة بعد.",
    conceptNote: "تصور مبدئي — المنتجات تقريبية، والمقاسات والألوان والأماكن استرشادية. أي قطعة غير موجودة في قائمة منتجاتك (مثل الكنبة) للتوضيح فقط وليست للبيع.",
    textOnly: "وضع المعاينة بدون مفتاح: هذه الصورة مولّدة من النص فقط ولم تُستخدم صورة غرفتك. أضف مفتاح Pollinations المجاني للتصميم داخل غرفتك الحقيقية.",
    demo: "مخرجات تجريبية — ليست صورة بالذكاء الاصطناعي.", roomEdit: "تصور بالذكاء الاصطناعي لغرفتك (أثاث توضيحي)", realProducts: "غرفتك بالمنتجات الحقيقية من القائمة", blendedBy: "الإضاءة مدمجة بواسطة", notBlended: "صور المنتجات موضوعة (الدمج بالذكاء الاصطناعي غير متاح الآن)", sceneRefined: "معاينة ثنائية الأبعاد — صور المنتجات موضوعة ومحسّنة بالذكاء الاصطناعي المحلي (ليست ثلاثية الأبعاد)", render3d: "عرض ثلاثي الأبعاد — كل منتج من الكتالوج نموذج ثلاثي الأبعاد أُعيد بناؤه من صورة التاجر، بإضاءة وظلال داخل غرفتك", render3dNote: "كل قطعة نموذج ثلاثي الأبعاد لمنتج الكتالوج بمقاسه في الكتالوج وموضوعة بكاميرا صورتك. الجوانب غير الظاهرة في صور التاجر تقديرية (القطع الدائرية بالتناظر). مقياس الغرفة والإضاءة مقدّران من الصورة.", basicPreview: "معاينة ثنائية الأبعاد — صور المنتجات موضوعة، ليست عرضًا ثلاثي الأبعاد", model3d: "نموذج ثلاثي الأبعاد", verticesFaces: "رؤوس / أوجه", rotate3d: "تدوير ثلاثي الأبعاد", sceneNote: "منتجات الكتالوج تحتفظ بصور التاجر الأصلية (مع ضبط الإضاءة). قد تكون الأجزاء المخفية في صورة المنتج تقديرية. المقاسات من الكتالوج؛ مقياس الغرفة والزوايا تقريبية.", redrawnBy: "المشهد أعيد رسمه من صور المنتجات الحقيقية بواسطة", notInPicture: "غير ظاهر في الصورة — لا توجد صورة منتج صالحة", productsNote: "هذه صور المنتجات الأصلية من التاجر موضوعة في صورتك بمقاساتها الحقيقية. المكان والزاوية تقريبيان.", renderProducts: "عرض المنتجات الحقيقية", save: "حفظ المنتج", unsave: "إزالة من المحفوظات", deletePhoto: "حذف الصورة", deletePhotoConfirm: "حذف صورة الغرفة نهائياً؟ التصميمات تحتفظ بقوائم منتجاتها.", share: "مشاركة", shareCopied: "تم نسخ رابط المشاركة", revoke: "إلغاء", alternatives: "بدائل", addProduct: "إضافة منتج", search: "ابحث في المنتجات",
    credits: "رصيد متبقٍ هذا الشهر", start: "ارفع صورة غرفتك، ثم أخبرني بالطابع والميزانية التي تريدها.", describe: "صورة الغرفة جاهزة. قل لي الطابع والميزانية والقطع التي تريدها.", empty: "سيظهر تصميمك هنا.", unknownPrice: "السعر غير معروف",
    warnings: "ملاحظات", planner: "المخطِّط", image: "الصورة", job: "جارٍ العمل", close: "إغلاق", select: "اختيار", current: "الحالية", restore: "فتح",
    placement: "تفاصيل وضع المنتجات", placed: "تم وضعها", sizeUsed: "المقاس المستخدم", sizeCatalog: "مقاس الكتالوج", sizeTypical: "مقاس تقريبي (لا يوجد مقاس في الكتالوج)", fitConfidence: "دقة الملاءمة",
    photoIsolated: "صورة منتج نظيفة", photoScene: "معزول من صورة منسقة", photoMulti: "قطعة واحدة من صورة بها عدة قطع", photoSet: "طقم محفوظ معاً", photoUnverified: "الصورة غير متحقق منها",
    ambiguousPhoto: "الصورة غير واضحة", roomScale: "مقياس الغرفة", sizeSaved: "اتحفظ. الصورة الجاية هتستخدمه.", cameraMeasured: "بقياسك", cameraDepth: "تقدير من نموذج العمق", cameraReference: "تقدير من ارتفاع الحائط / الباب", cameraAssumed: "تقديري (ارتفاع كاميرا معتاد)", debugView: "عرض التصحيح",
    noAlternatives: "لا يوجد منتج آخر من هذا النوع يمكن عرضه في غرفتك حاليًا (تُعرض فقط المنتجات التي لها صورة كتالوج نظيفة).",
    noCheaper: "هذا أرخص منتج من نوعه يمكن عرضه في غرفتك حاليًا.", noPremium: "هذا أغلى منتج من نوعه يمكن عرضه في غرفتك حاليًا.",
    roomChangedNote: "تنبيه: غيّر الذكاء الاصطناعي غرفتك — أضاف أشياء ليست في قائمة منتجاتك أو غيّر الجدران أو زاوية الكاميرا. المنتجات الموجودة في القائمة فقط هي الحقيقية. أعد الإنشاء، أو استخدم خدمة صور أخرى من الإعدادات ← الذكاء الاصطناعي عبر الإنترنت.",
    aiPhotoBtn: "إنشاء صورة بالذكاء الاصطناعي", tryAnother: "جرّب شكلاً آخر", aiPhoto: "صورة بالذكاء الاصطناعي", aiPhotoNote: "صورة غرفتك نفسها مع صور المنتجات الحقيقية للتاجر بمقاساتها وكمياتها في الكتالوج. الغرفة والمنتجات تظهر كما صُوِّرت تمامًا؛ الظلال والإضاءة تقريبية.", lightApplied: "أُضيفت إضاءة بالذكاء الاصطناعي حول المنتجات", lightNotApplied: "الإضاءة: تظليل محلي فقط", aiRendered: "تصيير واقعي بالذكاء الاصطناعي", checkedCount: "تم الفحص: {n} من {of} قطع صحيحة", notChecked: "صورة بالذكاء الاصطناعي، لم تُفحص تلقائياً", stateShown: "في الصورة", stateUnchecked: "في الصورة، يُرجى التأكد", stateWrong: "لا يبدو صحيحاً في الصورة", aiRenderedNote: "يرسم الذكاء الاصطناعي كل منتج من صورته في الكتالوج، في المكان والمقاس المخططين لغرفتك. راجع التفاصيل الصغيرة في صفحة المنتج.",
    render3dTitle: "اختياري: يبني نماذج ثلاثية الأبعاد للمنتجات على هذا الكمبيوتر (يحتاج المحرك المحلي، حوالي 4.7 جيجابايت).",
    advanced: "متقدم", render3dBtn: "عرض ثلاثي الأبعاد", preview2d: "معاينة ثنائية الأبعاد", preview2dTitle: "معاينة سريعة مسطحة: صور المنتجات على صورتك، وليست تصميمًا ثلاثي الأبعاد.",
    render3dFailed: "لا يوجد تصميم ثلاثي الأبعاد", render3dFailedNote: "لم تُستبدل بصورة ثنائية الأبعاد. افحص محرك الذكاء الاصطناعي المحلي أو اختر المعاينة ثنائية الأبعاد صراحة.", openSettings: "افتح الإعدادات",
    editIn3d: "رتّب ثلاثي الأبعاد", exports: "تصدير", exportPng: "الصورة (PNG)", exportJpeg: "الصورة (JPEG)", exportBeforeAfter: "قبل / بعد", exportCsv: "قائمة المنتجات (CSV)", exportQuote: "عرض السعر (PDF)", exported: "تم الحفظ",
    edPick: "اختر قطعة…", edGlb: "تصدير المشهد ثلاثي الأبعاد (GLB)", edSave: "احفظ الترتيب", edSaving: "جارٍ الحفظ…", edUndo: "تراجع", edRedo: "إعادة", edRotL: "⟲ 15°", edRotR: "⟳ 15°", edDup: "تكرار", edDel: "حذف", edClose: "إغلاق المحرر",
    edHint: "اضغط على قطعة لتحديدها واسحبها على الأرض (قطع الحائط تتحرك على الحائط). R للتدوير، Delete للحذف، Ctrl+Z و Ctrl+Y للتراجع والإعادة. التكرار أو الحذف يغيّر الكمية والميزانية. احفظ ثم اعمل تصميمًا ثلاثي الأبعاد للصورة النهائية.",
    edOverlap: "متداخلة", edOutside: "خارج الغرفة", edNoSel: "لا شيء محدد", edSaved: "حُفظ الترتيب كنسخة جديدة — اعمل تصميمًا ثلاثي الأبعاد لتحديث الصورة.", edPieces: "قطعة",
    edUnavailable: "الترتيب ثلاثي الأبعاد يحتاج تصميمًا ثلاثي الأبعاد لهذا التصميم أولًا.",
  },
  catalog: { title: "المنتجات", search: "ابحث عن منتج", all: "كل الفئات", from: "من", variants: "اختيارات", results: "منتج", view3d: "عرض ثلاثي الأبعاد", in3d: "3D / AR", only3d: "المتاح بعرض 3D / AR فقط", sizes: "المقاس والسعر", photos: "الصور", shop: "افتحها في المتجر", back: "→ كل المنتجات", no3d: "لا يوجد عرض ثلاثي الأبعاد بعد. تحصل القطعة عليه فقط بعد مراجعة نموذجها مع صورتها ومقاسها في الكتالوج.", no3dSize: "هذا المقاس ليس له عرض ثلاثي الأبعاد بعد. اختر مقاسًا عليه علامة «3D / AR».", source: "مستوردة من المتجر الرسمي للتاجر.", sourceCsv: "قائمة أسعار شاهين فاروق ديزاينز المعتمدة (CSV) — الأسعار كما هي في القائمة." },
  merchant: { title: "لوحة التاجر", products: "المنتجات", imports: "عمليات الاستيراد", analytics: "الإحصاءات (آخر ٣٠ يوماً)", sync: "مزامنة من المتجر الآن", none: "لست عضواً في أي منظمة تاجر.", status: "الحالة" },
  admin: { title: "إدارة المنصة", jobs: "مهام التوليد", users: "المستخدمون", merchants: "التجار", usage: "الرصيد المستخدم هذا الشهر", assign: "تعيين باقة", approve: "موافقة", suspend: "إيقاف" },
  share: { title: "تصميم مُشارك", revoked: "هذا الرابط لم يعد متاحاً." },
  common: { save: "حفظ", cancel: "إلغاء", back: "رجوع", error: "حدث خطأ ما.", loading: "جارٍ التحميل…" },
};

export function dict(locale: Locale): Dict {
  return (locale === "ar" ? ar : en) as Dict;
}
export type { Dict };
