/*********************************************************
 * Core.gs — تطبيق واحد لكل سكريبتات QuickBooks
 * المشتريات (PO) + Google Ads + Meta + بوسطة + كاشير + مزامنة المنتجات
 *
 * النشر: Deploy > New deployment > Web app
 *   Execute as: Me    |    Who has access: Anyone
 *   (Anyone مطلوبة عشان webhooks بوسطة وشوبيفاي، والواجهة محمية بكلمة السر)
 *
 * كلمة السر: أضف Script Property باسم APP_PASSWORD
 *   تتحول تلقائياً لـ hash عند أول دخول وتتمسح.
 *
 * الملف ده بيحتوي على doGet و doPost الوحيدين في المشروع.
 *********************************************************/

const APP = {
  TITLE: 'PetFriend • QBO',
  UI_URL: 'https://osamamaklad-bit.github.io/qpo-accounting-app/',
  FAVICON: 'https://cdn.shopify.com/s/files/1/0690/9218/0245/files/Logo_32_-_32_Pix-01.png',
  WEBAPP_URL: 'https://script.google.com/macros/s/AKfycby5qiOh4iZ902dce7d7sPaKOmZy3pH92fCqL6mDwAfnPtIIC3ZjRDUlFCVsMhALMTUv/exec',   // يُستخدم لو Script Property WEBAPP_URL فاضية
  TZ: 'Africa/Cairo',
  SHOPIFY_VERSION: '2026-10',   // متاحة لحد 16 أكتوبر 2027 (لكل ملفات شوبيفاي)
  META_VERSION: 'v26.0',
  CURRENCY: 'EGP',         // عملة الشركة في QBO
  LATE_HOURS: 26,          // موعد يومي عدّى عليه أكتر من كده = متشتغلش
  SESSION_SEC: 6 * 3600,   // 6 ساعات (الحد الأقصى للكاش)
  LOG_TAB: 'Runs',
  LOG_KEEP: 1500,          // عدد صفوف السجل المحفوظة
  LOG_MAX: 45000           // أقصى طول للوج في الخلية
};

// ---------- كل السكريبتات ----------
// الترتيب والمجموعات في الواجهة: PLAN في Index.html
// actions: الدوال المسموح تشغيلها من الواجهة
//   preview: دالة التجربة التي تعمل أولًا وتظهر أرقامها في نافذة التأكيد
//   post: بيرحّل لـ QBO فعلاً، فالواجهة بتطلب تأكيد (إلا لو السكريبت في وضع التجربة)
//   confirm: بيطلب تأكيد دايماً
//   dry: زرار التجربة، بيظهر في الإعدادات ← وضع التجربة بس. مش بيغيّر "آخر تشغيل" في الرئيسية
//   extra: زرار تجربة إضافي بيظهر تحت زرار "جرّب" بتاع نفس السكريبت
// dryKey: مفتاح وضع التجربة بتاع السكريبت (dryRun_)
// triggers: المواعيد اللي الواجهة بتديرها (كل تشغيل مجدول بيتسجل في السجل)
const JOBS = [
  {
    id: 'po', name: 'استلام أوامر الشراء ← Bill في QBO', name_en: 'Purchase orders → QBO bills',
    desc: 'يقرأ التحويلات المستلمة من شوبيفاي، ويكتب الأصناف في ورقة PO، وينشئ Bill وقيد إعادة تصنيف.',
    desc_en: 'Pulls received transfers from Shopify, writes the items to the PO tab, and creates a bill plus a reclass journal.',
    dryKey: 'PO_DRY_RUN',
    actions: [
      { fn: 'poDry', label: 'تجربة بدون ترحيل', label_en: 'Test without posting', dry: true },
      { fn: 'dailyRun', label: 'سجّل البضاعة المستلمة', label_en: 'Bill received goods', post: true },
      { fn: 'testOne', label: 'معالجة آخر تحويل مستلم', label_en: 'Process latest received transfer', post: true },
      { fn: 'reclassExistingBills', label: 'إعادة تصنيف الفواتير الحالية', label_en: 'Reclass existing bills', post: true },
      { fn: 'markExistingAsProcessed', label: 'اعتبار كل التحويلات الحالية مُعالجة', label_en: 'Mark all current transfers as processed', confirm: true }
    ],
    triggers: [{ fn: 'cron_po', label: 'يوميًا', label_en: 'Daily', type: 'daily', hour: 15 }],
    props: ['SPREAD_SHEET_ID', 'QBO_INVENTORY_ASSET_ACCOUNT_ID', 'QBO_INVENTORY_OFFSET_ACCOUNT_ID', 'PO_DRY_RUN']
  },
  {
    id: 'gads', name: 'Google Ads ← قيود QBO', name_en: 'Google Ads → QBO journals',
    desc: 'المصروف اليومي (بعد انتهاء اليوم) من ورقة GADS التي تمتلئ وحدها، والدفعات والأرصدة من ورقة GADS_TX (تقرير الفوترة الذي تلصقه من جوجل).',
    desc_en: 'Daily spend (once the day is over) from the GADS tab, which fills itself; payments and credits from the GADS_TX tab (the Google billing report you paste).',
    dryKey: 'GADS_DRY_RUN',
    actions: [
      { fn: 'gadsSync50Dry', label: 'تجربة بدون ترحيل', label_en: 'Test without posting', dry: true },
      { fn: 'gadsSync50Post', label: 'رحّل المصروف والدفعات', label_en: 'Post spend and payments', post: true }
    ],
    triggers: [{ fn: 'cron_gads', label: 'يوميًا', label_en: 'Daily', type: 'daily', hour: 10 }],
    props: ['SPREAD_SHEET_ID2', 'QBO_GADS_EXPENSE_ACCOUNT_ID', 'QBO_GADS_CLEARING_ACCOUNT_ID', 'QBO_META_PAYMENT_ACCOUNT_ID', 'GADS_DRY_RUN']
  },
  {
    id: 'meta', name: 'Meta Ads ← قيود QBO', name_en: 'Meta Ads → QBO journals',
    desc: 'مصروف كل يوم من ميتا (بعد انتهاء اليوم): مدين مصروف إعلانات ميتا / دائن حساب ميتا الوسيط. ثم كل دفعة لميتا: مدين حساب ميتا الوسيط / دائن الحساب الذي يُدفع منه، وهو الحساب نفسه المستخدم لجوجل.',
    desc_en: 'Daily spend from Meta (after the day ends): debit Meta ads expense / credit Meta clearing. Then each payment to Meta: debit Meta clearing / credit the payment account, the same one Google uses.',
    dryKey: 'META_DRY_RUN',
    actions: [
      { fn: 'metaSpendDry', label: 'تجربة بدون ترحيل', label_en: 'Test without posting', dry: true },
      { fn: 'metaPaymentsTest', label: 'اقرأ دفعات ميتا', label_en: 'Read Meta payments', dry: true, extra: true },
      { fn: 'metaSpendPost', label: 'رحّل المصروف والدفعات', label_en: 'Post spend and payments', post: true }
    ],
    triggers: [{ fn: 'cron_meta', label: 'يوميًا (مصروف أمس والدفعات)', label_en: 'Daily (yesterday’s spend and payments)', type: 'daily', hour: 11 }],
    props: ['META_AD_ACCOUNT_ID', 'META_TOKEN', 'QBO_META_EXPENSE_ACCOUNT_ID', 'QBO_META_CLEARING_ACCOUNT_ID', 'QBO_META_PAYMENT_ACCOUNT_ID', 'META_DRY_RUN']
  },
  {
    id: 'bosta', name: 'تحويلات بوسطة ← قيد QBO', name_en: 'Bosta payouts → QBO journal',
    desc: 'قيد لكل Cash-out: تحصيل كل طلب، ورسوم بوسطة، والأرصدة الدائنة.',
    desc_en: 'One journal per cash-out: each order’s collection, Bosta fees and credits.',
    dryKey: 'BOSTA_DRY_RUN', webhook: 'bosta',
    actions: [
      { fn: 'bostaDry', label: 'تجربة بدون ترحيل', label_en: 'Test without posting', dry: true },
      { fn: 'runSync', label: 'رحّل التحويلات الجديدة', label_en: 'Post new payouts', post: true },
      { fn: 'checkProps', label: 'فحص الإعدادات', label_en: 'Check settings' }
    ],
    triggers: [{ fn: 'cron_bosta', label: 'يوميًا', label_en: 'Daily', type: 'daily', hour: 12 }],
    props: ['BOSTA_API_KEY', 'BOSTA_AUTH_HEADER_NAME', 'BOSTA_WEBHOOK_TOKEN', 'BOSTA_FEES_URL', 'BOSTA_PAYOUT_ORDERS_URL',
      'BOSTA_PAYOUT_START_DATE', 'BOSTA_DRY_RUN', 'QBO_BOSTA_CLEARING_ACCOUNT_ID', 'QBO_BOSTA_FEES_ACCOUNT_ID',
      'QBO_BOSTA_CREDITS_ACCOUNT_ID']
  },
  {
    id: 'kashier', name: 'تحويلات كاشير ← قيد QBO', name_en: 'Kashier payouts → QBO journal',
    desc: 'قيد لكل Payout مفصّل بالمدفوعات والرسوم لكل Settlement.',
    desc_en: 'One journal per payout, itemized by payment, with fees per settlement.',
    dryKey: 'KASHIER_PAYOUT_DRY_RUN',
    actions: [
      { fn: 'kashierDry', label: 'تجربة بدون ترحيل', label_en: 'Test without posting', dry: true },
      { fn: 'kashierPayoutRun', label: 'رحّل التحويلات الجديدة', label_en: 'Post new payouts', post: true },
      { fn: 'checkKashierProps', label: 'فحص الإعدادات', label_en: 'Check settings' },
      { fn: 'kashierWhyEmpty', label: 'لماذا لا توجد قيود؟', label_en: 'Why no journals?' },
      { fn: 'kashierListBooked', label: 'التحويلات المسجلة', label_en: 'Booked payouts' },
      { fn: 'kashierCheckUrls', label: 'فحص الروابط', label_en: 'Check URLs' }
    ],
    triggers: [{ fn: 'cron_kashier', label: 'يوميًا', label_en: 'Daily', type: 'daily', hour: 13 }],
    props: ['KASHIER_API_KEY', 'KASHIER_AUTH_HEADER', 'KASHIER_API_URL', 'KASHIER_SETTLEMENTS_URL', 'KASHIER_PAYMENTS_URL',
      'KASHIER_PAYOUT_START_DATE', 'KASHIER_PAYOUT_DRY_RUN', 'KASHIER_QBO_CLEARING_ACC_ID', 'KASHIER_FEES_ACC_ID',
      'KASHIER_LOGIN_URL', 'KASHIER_LOGIN_BODY', 'KASHIER_TOKEN_FIELD']
  },
  {
    id: 'products', name: 'بيانات المنتجات شوبيفاي ← QBO', name_en: 'Product details Shopify → QBO',
    desc: 'الاسم والـ SKU والسعر والتكلفة. لا يغيّر الكميات، فلها برنامج مستقل: تسوية كميات المخزون. يعمل مرة في اليوم، أو يدويًا من الزر. إذا كانت المنتجات كثيرة وتوقف قبل أن يكتمل، فاضغط الزر مرة أخرى لتتابع.',
    desc_en: 'Name, SKU, price and cost. Quantities have their own script: Stock quantities. Runs once a day or from the button. If it stops before finishing, press it again to continue.',
    dryKey: 'PRODUCTS_DRY_RUN',
    actions: [
      { fn: 'pqSyncAll', label: 'حدّث بيانات المنتجات', label_en: 'Update product details', confirm: true },
      { fn: 'pqDryRun', label: 'تجربة بدون ترحيل', label_en: 'Test without posting', dry: true },
      { fn: 'debugShopifyToken', label: 'فحص اتصال شوبيفاي', label_en: 'Check Shopify connection' }
    ],
    triggers: [
      { fn: 'cron_pqDaily', label: 'مزامنة كاملة يومية', label_en: 'Daily full sync', type: 'daily', hour: 3 }
    ],
    props: ['QBO_INCOME_ACCOUNT_ID', 'QBO_EXPENSE_ACCOUNT_ID', 'QBO_ASSET_ACCOUNT_ID',
      'QBO_INV_START_DATE', 'SHEET_ID', 'PRODUCTS_DRY_RUN']
  },
  {
    id: 'stock', name: 'تسوية كميات المخزون شوبيفاي ← QBO', name_en: 'Stock quantities Shopify → QBO',
    desc: 'الكمية الفعلية (on hand) مجموعة من كل مواقع شوبيفاي. يدويًا فقط، وفي اتجاه واحد: لا يتغير شيء في شوبيفاي. يعرض الزر الفروق أولًا ثم يسألك قبل الترحيل. اضغطه بعد تشغيل أوامر الشراء واعتماد مبيعات شوبيفاي في QuickBooks. التفاصيل في ورقة "Stock Sync".',
    desc_en: 'On-hand quantity, added up across all Shopify locations. By hand only and one way: nothing changes in Shopify. The button shows the differences first and asks before posting. Press it after purchase orders have run and Shopify sales are approved in QuickBooks. Details are in the "Stock Sync" sheet tab.',
    dryKey: 'STOCK_DRY_RUN',
    actions: [
      { fn: 'stockSync', label: 'قارن الكميات مع شوبيفاي', label_en: 'Compare quantities with Shopify', post: true, preview: 'stockDry' },
      { fn: 'stockDry', label: 'تجربة بدون ترحيل', label_en: 'Test without posting', dry: true }
    ],
    triggers: [],
    props: ['QBO_STOCK_OPENING_ACCOUNT_ID', 'QBO_STOCK_ADJUST_ACCOUNT_ID', 'STOCK_DRY_RUN']
  },
  {
    id: 'alex', name: 'مندوب إسكندرية ← قيد QBO', name_en: 'Alexandria rider → QBO journal',
    desc: 'يقرأ ورقة "Alex orders": الصافي للصندوق، والشحن مصروف، والتحصيل لكل طلب. قيد واحد لكل دفعة.',
    desc_en: 'Reads the "Alex orders" tab: net to the cash box, shipping as an expense, a collection line per order. One journal per batch.',
    dryKey: 'ALEX_DRY_RUN',
    actions: [
      { fn: 'alexPreview', label: 'تجربة بدون ترحيل', label_en: 'Test without posting', dry: true },
      { fn: 'alexPost', label: 'رحّل الدفعة', label_en: 'Post this batch', post: true }
    ],
    triggers: [],
    props: ['ALEX_SHEET_ID', 'ALEX_TAB', 'QBO_ALEX_SHIPPING_ACCOUNT_ID', 'ALEX_DRY_RUN']
  },
  {
    id: 'noon', name: 'كشف نون ← قيود QBO', name_en: 'Noon statement → QBO journals',
    desc: 'ترفع ملف المعاملات من نون في صفحة "نون": قيد واحد لكل حوالة يجمع طلباتها المطابقة في شوبيفاي ناقص الرسوم والإعلانات، وصافيه في حساب نون. لا يسجل دخول المبلغ إلى البنك، فهو من كشف البنك. ولا يسجل إيرادًا، فالإيراد من شوبيفاي وحده.',
    desc_en: 'Upload Noon’s transaction file in the Noon tab: one journal per payout gathers its orders that match Shopify, less fees and ads, with the net in the Noon account. Money reaching the bank is not posted; it comes from the bank statement. It never posts revenue; that comes from Shopify only.',
    dryKey: 'NOON_DRY_RUN',
    actions: [
      { fn: 'noonPreview', label: 'تجربة بدون ترحيل', label_en: 'Test without posting', dry: true },
      { fn: 'noonCheck', label: 'فحص الإعدادات والطلبات المعلقة', label_en: 'Check settings and waiting orders' }
    ],
    triggers: [],
    props: ['QBO_NOON_CLEARING_ACCOUNT_ID', 'QBO_NOON_FEES_ACCOUNT_ID', 'QBO_NOON_ADS_ACCOUNT_ID', 'QBO_BANK_ACCOUNT_ID', 'NOON_DRY_RUN']
  },
  {
    id: 'payroll', name: 'الرواتب والإيجارات ← قيود QBO', name_en: 'Payroll & rent → QBO journals',
    desc: 'إيجارات ورواتب من الصندوق أو البنك، شهريًا أو يدويًا، مع خصم جزاء أو سلفة. الموعد اليومي يذكّرك بالمستحق فقط، والدفع بزر منك. المدفوع من البنك يُسجَّل مستحقًا فقط، وتُسجَّل حوالته من كشف البنك. تُعدَّل البنود من صفحة "الرواتب".',
    desc_en: 'Rent and salaries paid from cash or bank, monthly or manual, with a penalty or advance deduction. The daily schedule only reminds you of what is due; you press the button to pay. Bank-paid lines are recorded as due only; the transfer comes from the bank statement. Edit the lines in the Payroll tab.',
    dryKey: 'PAYROLL_DRY_RUN',
    actions: [
      { fn: 'payrollPreview', label: 'تجربة بدون ترحيل', label_en: 'Test without posting', dry: true },
      { fn: 'payrollRunDue', label: 'ادفع المستحق الآن', label_en: 'Pay what is due now', post: true }
    ],
    triggers: [{ fn: 'cron_payroll', label: 'تذكير يومي بالبنود المستحقة (لا يرحّل شيئًا)', label_en: 'Daily reminder of what is due (posts nothing)', type: 'daily', hour: 9 }],
    props: ['QBO_RENT_EXPENSE_ACCOUNT_ID', 'QBO_SALARY_EXPENSE_ACCOUNT_ID', 'QBO_CASH_ACCOUNT_ID', 'QBO_PAYROLL_PAYABLE_ACCOUNT_ID',
      'QBO_PENALTIES_ACCOUNT_ID', 'QBO_ADVANCES_ACCOUNT_ID', 'PAYROLL_DRY_RUN']
  },
  {
    id: 'cash', name: 'عدّ الخزنة اليومي ← قيد QBO', name_en: 'Cash count → QBO journal',
    desc: 'عدّ الخزنة في آخر اليوم، ومعرفة الفرق عن رصيد QBO، وتسجيله. من صفحة "الخزنة".',
    desc_en: 'Count the cash box at the end of the day, see the difference from QBO and post it. Use the Cash box tab.',
    dryKey: 'CASH_DRY_RUN',
    actions: [
      { fn: 'cashPreview', label: 'تجربة بدون ترحيل', label_en: 'Test without posting', dry: true },
      { fn: 'cashCheck', label: 'فحص الإعدادات', label_en: 'Check settings' }
    ],
    triggers: [],
    props: ['QBO_CASH_DIFF_ACCOUNT_ID', 'CASH_DRY_RUN']
  },
  {
    id: 'suppliers', name: 'أرصدة الموردين من QBO', name_en: 'Supplier balances from QBO',
    desc: 'أرصدة الموردين وفواتيرهم المفتوحة من QBO، للعرض فقط. سجّل السداد من QuickBooks نفسه.',
    desc_en: 'Supplier balances and open bills from QBO, view only. Record payments in QuickBooks itself.',
    actions: [{ fn: 'suppliersCheck', label: 'اعرض الأرصدة', label_en: 'List balances' }],
    triggers: [],
    props: []
  },
  {
    id: 'backup', name: 'نسخة احتياطية أسبوعية', name_en: 'Weekly backup',
    desc: 'الرواتب والسلف وسجل عدّ الخزنة وعلامات الترحيل والإعدادات، في جدول خاص بك ودون المفاتيح السرية. الاسترجاع من الإعدادات ← أدوات.',
    desc_en: 'Payroll, advances, cash counts, posted markers and settings, in a private sheet of yours, without secret keys. Restore from Settings → Tools.',
    actions: [{ fn: 'backupNow', label: 'أنشئ نسخة الآن', label_en: 'Back up now' }],
    triggers: [{ fn: 'cron_backup', label: 'كل جمعة', label_en: 'Every Friday', type: 'weekly', day: 'FRIDAY', hour: 5 }],
    props: []
  }
];

const SHARED_PROPS = ['GO_LIVE_DATE', 'QBO_CLIENT_ID', 'QBO_CLIENT_SECRET', 'QBO_REFRESH_TOKEN', 'QBO_REALM_ID',
  'QBO_UNDEPOSITED_FUNDS_ACCOUNT_ID', 'QBO_COD_ACCOUNT_ID', 'SHOP', 'CLIENT_ID', 'CLIENT_SECRET', 'WEBAPP_URL'];

const SECRET_KEYS = ['QBO_CLIENT_SECRET', 'QBO_REFRESH_TOKEN', 'CLIENT_SECRET', 'CLIENT_SECRET_QBO', 'META_TOKEN',
  'BOSTA_API_KEY', 'BOSTA_WEBHOOK_TOKEN', 'KASHIER_API_KEY', 'KASHIER_LOGIN_BODY', 'KASHIER_TEST_KEY', 'WEBHOOK_KEY'];
const BOOL_KEYS = JOBS.map(function (j) { return j.dryKey; }).filter(Boolean);

// ---------- وضع التجربة ----------
// بوسطة وكاشير والرواتب وإسكندرية: أي حاجة غير false = تجربة (حتى لو فاضي).
// الأربعة دول كانوا بيرحّلوا فعلي قبل ما يبقى ليهم وضع تجربة، ففاضي = فعلي، و true بس = تجربة.
const DRY_ONLY_IF_TRUE = ['PO_DRY_RUN', 'GADS_DRY_RUN', 'META_DRY_RUN', 'PRODUCTS_DRY_RUN'];
let FORCE_DRY = false;   // زرار "تجربة بدون ترحيل": تجربة للتشغيل ده بس، مهما كان الإعداد
function dryRun_(key) {
  if (FORCE_DRY) return true;
  const v = String(PropertiesService.getScriptProperties().getProperty(key) || '').trim().toLowerCase();
  return DRY_ONLY_IF_TRUE.indexOf(key) > -1 ? v === 'true' : v !== 'false';
}
function withDry_(fn) {
  FORCE_DRY = true;
  try { return fn(); } finally { FORCE_DRY = false; }
}

// ---------- تاريخ البدء الفعلي ----------
// GO_LIVE_DATE (yyyy-MM-dd): لا تُرحَّل أي حركة قبله. إذا كان فارغًا فلا ترحيل فعليًا إطلاقًا (needGoLive_).
function goLive_() {
  const v = String(PropertiesService.getScriptProperties().getProperty('GO_LIVE_DATE') || '').trim();
  if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error('يجب أن يكون GO_LIVE_DATE بالشكل 2027-01-01، والقيمة الحالية: ' + v);
  return v;
}
function todayCairo_() { return Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyy-MM-dd'); }
function beforeGoLive_(day) { const g = goLive_(); return !!g && String(day) < g; }
// الترحيل الفعلي يحتاج إلى تاريخ بدء. التجربة تعمل من دونه.
function needGoLive_(dry) { if (!dry && !goLive_()) throw new Error('Missing script property: GO_LIVE_DATE'); }
function laterDate_(a, b) { return !b ? a : (a > b ? a : b); }

// ---------- المواعيد المجدولة (كلها بتسجل في السجل) ----------
function cron_po()      { cronRun_('po', 'dailyRun'); }
function cron_gads()    { cronRun_('gads', 'gadsSync50Post'); }
function cron_meta()    { cronRun_('meta', 'metaSpendPost'); }
function cron_bosta()   { cronRun_('bosta', 'dailySync'); }
function cron_kashier() { cronRun_('kashier', 'kashierPayoutDaily'); }
function cron_pqDaily() { cronRun_('products', 'pqSyncAll'); }
function cron_payroll() { cronRun_('payroll', 'payrollRemind'); }

// فحص الاتصالات كل يوم الصبح (قراية بس). بيتفعّل لوحده أول مرة، وبيتقفل من تاب الاتصالات.
const HEALTH_TRIGGER = { fn: 'cron_health', type: 'daily', hour: 8 };
function cron_health() {
  try { healthRun_(); } catch (err) { out_('ERROR', 'Health check failed: ' + err); }
}
// نفس الفكرة للنسخة الأسبوعية (APP_BACKUP_AUTO). مفتاح flag بيمنع إنه يتفتح تاني لو صاحبه قفله
function autoTrigger_(P, all, trig, def, flag) {
  const on = trig.some(function (x) { return x.getHandlerFunction() === def.fn; });
  if (on || all[flag]) return on;
  try {
    makeTrigger_(def, def.hour);
    P.setProperty(flag, '1');
    return true;
  } catch (err) { out_('ERROR', 'Trigger ' + def.fn + ': ' + err); return false; }
}
function makeTrigger_(def, hour) {
  const b = ScriptApp.newTrigger(def.fn).timeBased();
  if (def.type === 'minutes') b.everyMinutes(def.every || 1).create();
  else (def.type === 'weekly' ? b.onWeekDay(ScriptApp.WeekDay[def.day]) : b.everyDays(1)).atHour(hour).inTimezone(APP.TZ).create();
}
const AUTO_FLAGS = { cron_health: 'APP_HEALTH_AUTO', cron_backup: 'APP_BACKUP_AUTO' };

/* آخر مرة جوجل شغّل كل موعد فعلًا (APP_CRON_<fn>)، سواء التشغيل نجح أو لأ.
 * موعد متفعّل ومعندوش وقت متسجل بيبدأ العد من أول مرة الواجهة تتفتح. */
function cronSeen_(fn) { PropertiesService.getScriptProperties().setProperty('APP_CRON_' + fn, nowStr_()); }
function lateSince_(job, all, trig) {
  let since = '';
  job.triggers.forEach(function (tr) {
    if (tr.type === 'minutes' || !trig.some(function (x) { return x.getHandlerFunction() === tr.fn; })) return;
    const seen = all['APP_CRON_' + tr.fn], limit = nowStr_(new Date(Date.now() - (APP.LATE_HOURS + (tr.type === 'weekly' ? 144 : 0)) * 36e5));
    if (!seen) cronSeen_(tr.fn);
    else if (seen < limit) since = seen;
  });
  return since;
}

// الخطأ بيتسجل في السجل بس. مش بنرمي exception عشان جوجل ما يبعتش إيميل فشل.
function cronRun_(jobId, fn) {
  JOBS.forEach(function (j) { if (j.id === jobId) j.triggers.forEach(function (tr) { cronSeen_(tr.fn); }); });
  runLogged_(jobId, 'schedule', fn, function () { return globalThis[fn](); });
}

/* ============================================================
   WEB APP
   ============================================================ */

function doGet(e) {
  // اختبار سريع: افتح رابط /exec?ping=1 ← لو ظهر {"ok":true,"ui":true} يبقى النسخة الجديدة متنشرة
  if (e && e.parameter && e.parameter.ping) return uiJson_({ ok: true, ui: true, time: new Date().toISOString() });
  // أمان: مفيش HtmlService هنا عن قصد. أي صفحة HtmlService في web app شغال باسم صاحبه ومفتوح للكل
  // بتسمح لأي زائر يشغّل أي دالة عامة (google.script.run.alexPost() مثلاً) من غير كلمة سر.
  // الواجهة الوحيدة هي GitHub Pages، وبتكلم uiApi_ اللي كل دوالها بتتحقق من الجلسة.
  return uiJson_({ ok: true, ui: APP.UI_URL });
}

function doPost(e) {
  const p = (e && e.parameter) || {};
  if (p.src === 'ui') return uiApi_(e);             // الواجهة على GitHub Pages
  if (p.src === 'pq') return uiJson_({ ok: true, ignored: 'products sync daily or manually' });   // ويب هوك شوبيفاي القديم
  // ويب هوك بوسطة: التوكن بيتراجع هنا قبل أي تسجيل أو تشغيل، عشان أي طلب مجهول ميملاش السجل ولا يستهلك الحصة
  const want = PropertiesService.getScriptProperties().getProperty('BOSTA_WEBHOOK_TOKEN') || '';
  if (!want || !safeEq_(String(p.token || ''), want)) { secNote_('hook'); return uiJson_({ ok: false, error: 'unauthorized' }); }
  const r = runLogged_('bosta', 'webhook', 'handleBostaWebhook_', function () { return handleBostaWebhook_(e); });
  return r.result || uiJson_({ ok: false, error: r.error || r.summary });
}

// الواجهة اللي برة Apps Script (GitHub Pages) بتبعت POST بـ {fn, args}
// كل دالة هنا بتتحقق من التوكن بنفسها (auth_) ما عدا الدخول والخروج.
const UI_API = ['api_login', 'api_logout', 'api_changePassword', 'api_state', 'api_runAction', 'api_setTrigger',
  'api_deleteTrigger', 'api_logs', 'api_logDetail', 'api_hideAlert', 'api_settings', 'api_saveSettings', 'api_qboAccounts',
  'api_testConnections', 'api_importProps', 'api_cleanupProps', 'api_healthCheck',
  'api_payroll', 'api_payrollSave', 'api_payrollPay', 'api_payrollAdvance', 'api_payrollStatement', 'api_alexBox', 'api_alexPreview', 'api_alexPost',
  'api_accountsCheck', 'api_cashBox', 'api_cashCount', 'api_cashAdjust', 'api_suppliers',
  'api_noonBox', 'api_noonPreview', 'api_noonPost', 'api_noonSettle',
  'api_backups', 'api_backupPreview', 'api_backupRestore'];

// ترسل الواجهة وضع التجربة الذي رآه المستخدم (dry). إذا تغيّر الوضع بعد فتح الصفحة فلا يُنفَّذ شيء،
// حتى لا يرحّل زر مكتوب عليه "تجربة" قيدًا فعليًا، أو العكس.
function modeCheck_(fn, args, seen) {
  let key = fn === 'api_payrollPay' || fn === 'api_payrollAdvance' ? 'PAYROLL_DRY_RUN' : fn === 'api_cashAdjust' ? 'CASH_DRY_RUN' : fn === 'api_noonPost' ? 'NOON_DRY_RUN' : fn === 'api_alexPost' ? 'ALEX_DRY_RUN' : '';
  if (fn === 'api_runAction') {
    const job = JOBS.filter(function (j) { return j.id === args[1]; })[0];
    const act = job && job.actions.filter(function (a) { return a.fn === args[2]; })[0];
    if (act && !act.dry && (act.post || act.confirm)) key = job.dryKey || '';
  }
  if (!key) return;
  auth_(args[0]);
  if (seen !== dryRun_(key)) {
    throw new Error('لم يُنفَّذ شيء: وضع التجربة تغيّر منذ أن فتحت هذه الصفحة. حدّث الصفحة، وراجع الوضع، ثم أعد المحاولة. / Nothing was done: the dry-run mode changed since you opened this page. Refresh and try again.');
  }
}

function uiApi_(e) {
  let out;
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const fn = String(body.fn || '');
    if (UI_API.indexOf(fn) < 0) throw new Error('Unknown API: ' + fn);
    const args = Array.isArray(body.args) ? body.args : [];
    modeCheck_(fn, args, body.dry);
    out = { ok: true, result: globalThis[fn].apply(null, args) };
  } catch (err) {
    out = { ok: false, error: String((err && err.message) || err) };
  }
  return uiJson_(out);
}

// مستقلة عن json_ اللي في Bosta.gs عشان الواجهة تشتغل حتى لو الملف ده مش موجود
function uiJson_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/* ============================================================
   تسجيل التشغيل
   ============================================================ */

function nowStr_(d) { return Utilities.formatDate(d || new Date(), APP.TZ, 'yyyy-MM-dd HH:mm:ss'); }

// تشغيل "شغال" من أكتر من 7 دقايق يبقى جوجل وقفه (الحد 6 دقايق)
function isStale_(time) { return String(time) < nowStr_(new Date(Date.now() - 7 * 60000)); }

// قفل لكل سكريبت: يمنع نفس السكريبت يشتغل مرتين في نفس الوقت (زرار اتداس مرتين، أو يدوي + موعد)
function acquireJob_(jobId) {
  const L = LockService.getScriptLock();   // بيتمسك أجزاء من الثانية بس
  if (!L.tryLock(15000)) return false;
  try {
    const c = CacheService.getScriptCache();
    if (c.get('APP_RUN_' + jobId)) return false;
    c.put('APP_RUN_' + jobId, String(Date.now()), 420);   // بيتفك لوحده بعد 7 دقايق لو التشغيل اتقطع
    return true;
  } finally {
    L.releaseLock();
  }
}
function releaseJob_(jobId) { CacheService.getScriptCache().remove('APP_RUN_' + jobId); }

function runLogged_(jobId, source, action, fn) {
  const P = PropertiesService.getScriptProperties();
  // زرار التجربة بيتسجل في السجل بس، عشان ميغطيش على نتيجة آخر تشغيل حقيقي
  const isTest = JOBS.some(function (j) { return j.id === jobId && j.actions.some(function (a) { return a.dry && a.fn === action; }); });
  const setLast = function (o) { if (!isTest) P.setProperty('APP_LAST_' + jobId, JSON.stringify(o)); };
  const id = 'r' + Utilities.getUuid().replace(/-/g, '').substring(0, 9);
  const startTime = nowStr_();

  if (!acquireJob_(jobId)) {
    const msg = 'تم التخطي: هذا البرنامج يعمل الآن. انتظر حتى ينتهي ثم أعد المحاولة.';
    writeLog_([id, startTime, jobId, source, action, 'warn', 0, msg, msg]);
    return { id: id, status: 'warn', error: '', summary: msg, secs: 0, log: msg, result: undefined };
  }

  try {
    // بيتسجل أول ما يبدأ، عشان لو جوجل وقفه عند 6 دقايق يفضل باين في السجل
    writeLog_([id, startTime, jobId, source, action, 'running', '', 'قيد التشغيل...', '']);
    setLast({ time: startTime, status: 'running', action: action, source: source, summary: 'قيد التشغيل...' });

    const buf = [];
    const t0 = Date.now();
    try { Logger.clear(); } catch (x) {}

    let result, error = '';
    try {
      result = fn();
    } catch (err) {
      error = String((err && err.message) || err);
      buf.push('ERROR: ' + ((err && err.stack) || err));
    }

    let lg = '';
    try { lg = Logger.getLog(); } catch (x) {}
    const text = ((lg ? lg + '\n' : '') + buf.join('\n')).trim();
    const resText = resultText_(result);
    const status = error ? 'error' : resultStatus_(result) ||
      (/"error"\s*:|FAILED|Failed |WARN: |ERROR: |"timedOut":true/.test(resText + '\n' + text) ? 'warn' : 'ok');
    const lines = text.split('\n').filter(String)
      .map(function (l) { return l.replace(/^.*?\b(INFO|WARNING|SEVERE): /, ''); });   // من غير ختم الوقت بتاع Logger
    const summary = (error || resText || lines[lines.length - 1] || 'تم دون مخرجات · Done, no output').substring(0, 300);
    const secs = Math.round((Date.now() - t0) / 100) / 10;

    finishLog_(id, [id, startTime, jobId, source, action, status, secs, summary,
      (resText ? 'RESULT: ' + resText + '\n\n' : '') + text]);

    setLast({ time: startTime, status: status, action: action, source: source, summary: summary.substring(0, 200) });
    if (status === 'ok' && !isTest) hiddenSet_(jobId, null);   // المشكلة اتحلت: لو رجعت تظهر من جديد

    return { id: id, status: status, error: error, summary: summary, secs: secs,
      log: text.slice(-20000), result: result };
  } finally {
    releaseJob_(jobId);
  }
}

// كل السكريبتات بتكتب هنا بدل console.log: Logger هو اللي بيوصل لسجل الواجهة
// (تبديل console.log مش بيشتغل في Apps Script، فاللوج كان بيضيع)
function out_(level) {
  const msg = Array.prototype.slice.call(arguments, 1).map(function (a) {
    if (typeof a === 'string') return a;
    if (a instanceof Error) return a.stack || String(a);
    try { return JSON.stringify(a); } catch (x) { return String(a); }
  }).join(' ');
  Logger.log((level ? level + ': ' : '') + msg);
}

// الحالة من عدد الفشل نفسه: كله فشل = خطأ، جزء فشل = تحذير. '' = مفيش عدد في النتيجة
function resultStatus_(r) {
  if (!r || typeof r !== 'object') return '';
  const n = Array.isArray(r.failed) ? r.failed.length : Number(r.failed) || 0;
  if (!n) return '';
  const good = Array.isArray(r.processed) ? r.processed.length
    : (Number(r.created) || 0) + (Number(r.updated) || 0) + (Number(r.noChanges) || 0);
  return good ? 'warn' : 'error';
}

function resultText_(r) {
  if (r === undefined || r === null) return '';
  if (typeof r.getContent === 'function') return r.getContent();
  if (typeof r === 'object') { try { return JSON.stringify(r); } catch (x) { return String(r); } }
  return String(r);
}

function logSheet_() {
  const P = PropertiesService.getScriptProperties();
  const id = P.getProperty('APP_LOG_SHEET_ID');
  let ss = null;
  if (id) { try { ss = SpreadsheetApp.openById(id); } catch (x) { ss = null; } }
  if (!ss) {
    ss = SpreadsheetApp.create('PetFriend QBO – سجل التشغيل');
    P.setProperty('APP_LOG_SHEET_ID', ss.getId());
  }
  const sh = ss.getSheetByName(APP.LOG_TAB) || ss.insertSheet(APP.LOG_TAB);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, 9).setValues([['Id', 'Time', 'Job', 'Source', 'Action', 'Status', 'Seconds', 'Summary', 'Log']]);
    sh.setFrozenRows(1);
  }
  if (P.getProperty('APP_LOG_FMT') !== '2') {     // كل الأعمدة نص، عشان الوقت والـ Id ما يتحولوش لأرقام
    sh.getRange('A:I').setNumberFormat('@');
    P.setProperty('APP_LOG_FMT', '2');
  }
  return sh;
}

function logRow_(row) {
  row[8] = String(row[8]).substring(0, APP.LOG_MAX);
  return row.map(function (v) { return typeof v === 'number' ? v : String(v); });
}

// appendRow عملية واحدة، فتشغيلين في نفس اللحظة ما يكتبوش فوق بعض
function writeLog_(row) {
  try {
    const sh = logSheet_();
    sh.appendRow(logRow_(row));
    const last = sh.getLastRow();
    if (last > APP.LOG_KEEP + 1) sh.deleteRows(2, last - APP.LOG_KEEP - 1);   // أقدم صفوف
  } catch (err) {
    out_('ERROR', 'Log write failed: ' + err);
  }
}

function finishLog_(id, row) {
  try {
    const sh = logSheet_();
    const cell = sh.getRange('A:A').createTextFinder(id).matchEntireCell(true).findNext();
    if (!cell) return writeLog_(row);
    sh.getRange(cell.getRow(), 1, 1, row.length).setValues([logRow_(row)]);
  } catch (err) {
    out_('ERROR', 'Log update failed: ' + err);
  }
}

/* ============================================================
   كلمة السر والجلسات
   ============================================================ */

function pwHash_(pw) {
  const P = PropertiesService.getScriptProperties();
  let salt = P.getProperty('APP_PW_SALT');
  if (!salt) { salt = Utilities.getUuid(); P.setProperty('APP_PW_SALT', salt); }
  let h = salt + '|' + pw;
  for (let i = 0; i < 300; i++) {
    h = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h, Utilities.Charset.UTF_8));
  }
  return h;
}

function safeEq_(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function sessionGen_() {
  return PropertiesService.getScriptProperties().getProperty('APP_SESSION_GEN') || '1';
}

/* سجل أمان بسيط (APP_SEC): آخر دخول ناجح، ومحاولات الدخول الغلط وطلبات الويب هوك المرفوضة في آخر 24 ساعة */
function secRead_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('APP_SEC') || '{}'); } catch (e) { return {}; }
}
function secNote_(kind) {
  try {
    const s = secRead_(), now = Date.now(), day = now - 864e5;
    if (kind === 'ok') s.lastOk = now;
    else {
      const k = kind === 'hook' ? 'hooks' : 'fails';
      s[k] = (s[k] || []).filter(function (x) { return x > day; }).concat([now]).slice(-50);
    }
    PropertiesService.getScriptProperties().setProperty('APP_SEC', JSON.stringify(s));
  } catch (e) {}
}
function secSummary_() {
  const s = secRead_(), day = Date.now() - 864e5, f = (s.fails || []).filter(function (x) { return x > day; }),
    h = (s.hooks || []).filter(function (x) { return x > day; });
  const fmt = function (x) { return x ? nowStr_(new Date(x)) : ''; };
  return { lastOk: fmt(s.lastOk), fails24h: f.length, lastFail: fmt(f[f.length - 1]), hooks24h: h.length };
}

function auth_(token) {
  const v = token ? CacheService.getScriptCache().get('APP_S_' + token) : null;
  if (!v || v !== sessionGen_()) throw new Error('AUTH');
}

/* قفل الدخول: 5 محاولات غلط = 15 دقيقة.
 * الجهاز اللي دخل صح قبل كده ليه عدّاد لوحده، فمحاولات حد غريب مش بتقفل عليك.
 * المحاولة بتتحسب تحت قفل *قبل* مراجعة كلمة السر، فالمحاولات المتوازية مش بتعدّي الحد. */
const LOGIN_MAX = 5, LOGIN_LOCK_SEC = 900, DEVICES_MAX = 10;
function devHash_(device) {
  if (!/^[0-9a-f]{32}$/.test(String(device || ''))) return '';
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(device), Utilities.Charset.UTF_8));
}
function devices_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('APP_DEVICES') || '[]'); } catch (e) { return []; }
}
function withLock_(fn) {
  const L = LockService.getScriptLock();
  if (!L.tryLock(10000)) throw new Error('الخادم مشغول، أعد المحاولة / Busy, try again');
  try { return fn(); } finally { L.releaseLock(); }
}
function loginAttempt_(key) {
  withLock_(function () {
    const c = CacheService.getScriptCache(), n = Number(c.get(key) || 0);
    if (n >= LOGIN_MAX) throw new Error('محاولات خاطئة كثيرة. أعد المحاولة بعد 15 دقيقة.');
    c.put(key, String(n + 1), LOGIN_LOCK_SEC);
  });
}
// لو الدخول مقفول على جهاز جديد: شغّل الدالة دي من محرر Apps Script
function unlockLogin() {
  CacheService.getScriptCache().remove('APP_FAILS');
  out_('', 'Login unlocked');
}

function api_login(pw, device) {
  const cache = CacheService.getScriptCache();
  const dev = devHash_(device), known = !!dev && devices_().indexOf(dev) > -1;
  const failKey = known ? 'APP_FAILS_' + dev : 'APP_FAILS';
  loginAttempt_(failKey);

  const P = PropertiesService.getScriptProperties();
  const plain = P.getProperty('APP_PASSWORD');
  if (plain) {
    P.setProperty('APP_PASSWORD_HASH', pwHash_(plain));
    P.deleteProperty('APP_PASSWORD');
  }
  const hash = P.getProperty('APP_PASSWORD_HASH');
  if (!hash) throw new Error('لم يتم ضبط كلمة السر. أضف Script Property باسم APP_PASSWORD.');

  if (!safeEq_(pwHash_(String(pw || '')), hash)) {
    secNote_('fail');
    Utilities.sleep(1500);                 // بيبطّأ التخمين
    throw new Error('كلمة السر غير صحيحة');
  }
  cache.remove(failKey);
  if (dev && !known) withLock_(function () {
    P.setProperty('APP_DEVICES', JSON.stringify(devices_().filter(function (x) { return x !== dev; }).concat([dev]).slice(-DEVICES_MAX)));
  });
  secNote_('ok');
  const token = Utilities.getUuid() + Utilities.getUuid();
  cache.put('APP_S_' + token, sessionGen_(), APP.SESSION_SEC);
  return token;
}

function api_logout(t) {
  if (t) CacheService.getScriptCache().remove('APP_S_' + t);
  return true;
}

function api_changePassword(t, oldPw, newPw) {
  auth_(t);
  const P = PropertiesService.getScriptProperties();
  if (!safeEq_(pwHash_(String(oldPw || '')), P.getProperty('APP_PASSWORD_HASH') || '')) {
    throw new Error('كلمة السر الحالية غير صحيحة');
  }
  newPw = String(newPw || '');
  if (newPw.length < 12) throw new Error('يجب أن تتكون كلمة السر الجديدة من 12 حرفًا على الأقل / At least 12 characters');
  if (newPw === String(oldPw || '')) throw new Error('يجب أن تختلف كلمة السر الجديدة عن الحالية / Must differ from the current one');
  P.setProperty('APP_PASSWORD_HASH', pwHash_(newPw));
  P.setProperty('APP_SESSION_GEN', String(Number(sessionGen_()) + 1));   // يخرج كل الجلسات
  P.deleteProperty('APP_DEVICES');
  return true;
}

/* ============================================================
   API للواجهة
   ============================================================ */

function findJob_(id) {
  const j = JOBS.filter(function (x) { return x.id === id; })[0];
  if (!j) throw new Error('Unknown job: ' + id);
  return j;
}

function webhookUrl_(kind) {
  const P = PropertiesService.getScriptProperties();
  let base = (P.getProperty('WEBAPP_URL') || APP.WEBAPP_URL || '').trim();
  if (!base) { try { base = ScriptApp.getService().getUrl(); } catch (x) {} }
  if (!base) return '';
  if (kind === 'bosta') {
    const t = P.getProperty('BOSTA_WEBHOOK_TOKEN');
    return t ? base + '?token=' + encodeURIComponent(t) : '';
  }
  return '';
}

// اللي بيظهر للسكريبت في الرئيسية: آخر تشغيل، أو تنبيه إن موعده اليومي متشتغلش
function jobLast_(job, all, trig) {
  const since = lateSince_(job, all, trig);
  if (since) return { time: since, status: 'late', action: '', source: 'schedule', summary: 'لم يعمل الموعد منذ ' + since + ' / The schedule has not run since then' };
  return lastRun_(all['APP_LAST_' + job.id]);
}
// مشكلة في الاتصالات من آخر فحص (الأخطاء بس، التحذيرات بتفضل في تاب الاتصالات)
function healthLast_(all) {
  const H = JSON.parse(all.APP_HEALTH || 'null');
  const bad = ((H && H.checks) || []).filter(function (c) { return c.status === 'error'; }).map(function (c) { return c.id; });
  return bad.length ? { time: H.time, status: 'error', summary: bad.join(',') } : null;
}
function lastRun_(json) {
  const L = JSON.parse(json || 'null');
  if (L && L.status === 'running' && isStale_(L.time)) { L.status = 'stopped'; L.summary = 'توقف التشغيل: تجاوز حد جوجل البالغ 6 دقائق'; }
  return L;
}

/* إخفاء "محتاج انتباهك" (APP_HIDDEN):
 *   done   = التشغيل ده بس. أي تشغيل جديد فيه مشكلة بيظهر.
 *   forget = نفس المشكلة (نفس الحالة والرسالة) حتى لو اتكررت، لحد ما الرسالة تتغير أو السكريبت ينجح. */
function hiddenAll_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('APP_HIDDEN') || '{}'); } catch (e) { return {}; }
}
function hiddenSet_(jobId, v) {
  const h = hiddenAll_();
  if (!v && !h[jobId]) return;
  if (v) h[jobId] = v; else delete h[jobId];
  PropertiesService.getScriptProperties().setProperty('APP_HIDDEN', JSON.stringify(h));
}
function isHidden_(h, L) {
  if (!h || !L) return false;
  return h.mode === 'forget' ? h.status === L.status && h.summary === L.summary
    : h.time === L.time && (L.status !== 'late' || h.day === todayCairo_());   // موعد لسه واقف بيظهر تاني يوم
}
function api_hideAlert(t, jobId, time, mode) {
  auth_(t);
  const all = PropertiesService.getScriptProperties().getProperties();
  const L = jobId === 'health' ? healthLast_(all) : jobLast_(findJob_(jobId), all, ScriptApp.getProjectTriggers());
  if (mode === 'show') hiddenSet_(jobId, null);
  else if (L && L.time === time) {   // لو حصل تشغيل أحدث من اللي ظاهر على الشاشة، مش بنخفيه
    hiddenSet_(jobId, mode === 'forget' ? { mode: 'forget', status: L.status, summary: L.summary } : { mode: 'done', time: L.time, day: todayCairo_() });
  }
  return api_state(t);
}

function api_state(t) {
  auth_(t);
  const P = PropertiesService.getScriptProperties();
  const all = P.getProperties();
  let trig = ScriptApp.getProjectTriggers();
  const healthAuto = autoTrigger_(P, all, trig, HEALTH_TRIGGER, AUTO_FLAGS.cron_health);
  if (!all.APP_BACKUP_AUTO) { autoTrigger_(P, all, trig, findJob_('backup').triggers[0], AUTO_FLAGS.cron_backup); trig = ScriptApp.getProjectTriggers(); }
  const known = {}, hidden = hiddenAll_();
  known[HEALTH_TRIGGER.fn] = 1;

  const jobs = JOBS.map(function (j) {
    const last = jobLast_(j, all, trig), startKey = j.props.filter(function (k) { return /_PAYOUT_START_DATE$/.test(k); })[0];
    return {
      id: j.id, name: j.name, name_en: j.name_en || '', desc: j.desc || '', desc_en: j.desc_en || '',
      actions: j.actions.filter(function (a) { return a.fn !== 'markExistingAsProcessed' || !poMarkLocked_(); }),
      last: last, hidden: isHidden_(hidden[j.id], last),
      dry: !!j.dryKey && dryRun_(j.dryKey),
      start: startKey ? (all[startKey] && all.GO_LIVE_DATE ? laterDate_(all[startKey], all.GO_LIVE_DATE) : '') : undefined,   // تاريخ بدء خاص بالبرنامج، وفارغ = لن يرحّل
      hook: !!(j.webhook && all.BOSTA_WEBHOOK_TOKEN),   // يعمل من إشعار خارجي حتى لو كان الموعد متوقفًا
      triggers: j.triggers.map(function (tr) {
        known[tr.fn] = 1;
        return {
          fn: tr.fn, label: tr.label, label_en: tr.label_en || '', type: tr.type, every: tr.every || null,
          hour: Number(all['APP_TRG_' + tr.fn] || tr.hour || 0),
          enabled: trig.some(function (x) { return x.getHandlerFunction() === tr.fn; })
        };
      })
    };
  });

  const others = trig.filter(function (x) { return !known[x.getHandlerFunction()]; })
    .map(function (x) { return { id: x.getUniqueId(), fn: x.getHandlerFunction(), type: String(x.getEventType()) }; });

  let payNext = null;
  try { payNext = payNext_(); } catch (e) {}   // معلومة زيادة: متوقفش الرئيسية
  return {
    payNext: payNext,
    now: nowStr_(), jobs: jobs, others: others, goLive: all.GO_LIVE_DATE || '',
    health: JSON.parse(all.APP_HEALTH || 'null'), healthHidden: isHidden_(hidden.health, healthLast_(all)), healthAuto: healthAuto,
    security: secSummary_(),
    logUrl: all.APP_LOG_SHEET_ID ? 'https://docs.google.com/spreadsheets/d/' + all.APP_LOG_SHEET_ID : ''
  };
}

function api_runAction(t, jobId, fn) {
  auth_(t);
  const job = findJob_(jobId);
  if (!job.actions.some(function (a) { return a.fn === fn; })) throw new Error('Action not allowed: ' + fn);
  if (typeof globalThis[fn] !== 'function') {
    throw new Error('الدالة ' + fn + ' غير موجودة. تأكد من نسخ ملفها إلى المشروع.');
  }
  const r = runLogged_(jobId, 'manual', fn, function () { return globalThis[fn](); });
  return { id: r.id, status: r.status, error: r.error, summary: r.summary, secs: r.secs, log: r.log, result: resultText_(r.result).substring(0, 20000) };
}

function api_setTrigger(t, fn, enabled, hour) {
  auth_(t);
  let def = fn === HEALTH_TRIGGER.fn ? HEALTH_TRIGGER : null;
  JOBS.forEach(function (j) { j.triggers.forEach(function (tr) { if (tr.fn === fn) def = tr; }); });
  if (!def) throw new Error('Unknown trigger: ' + fn);

  ScriptApp.getProjectTriggers().forEach(function (x) {
    if (x.getHandlerFunction() === fn) ScriptApp.deleteTrigger(x);
  });

  PropertiesService.getScriptProperties().deleteProperty('APP_CRON_' + fn);   // العد بيبدأ من جديد
  if (AUTO_FLAGS[fn]) PropertiesService.getScriptProperties().setProperty(AUTO_FLAGS[fn], '1');
  if (def === HEALTH_TRIGGER) hour = def.hour;

  const h = Math.max(0, Math.min(23, Number(hour) || 0));
  if (def.type !== 'minutes') PropertiesService.getScriptProperties().setProperty('APP_TRG_' + fn, String(h));   // الساعة بتتحفظ حتى لو الموعد مقفول

  if (enabled) makeTrigger_(def, h);
  return api_state(t);
}

function api_deleteTrigger(t, uid) {
  auth_(t);
  ScriptApp.getProjectTriggers().forEach(function (x) {
    if (x.getUniqueId() === uid) ScriptApp.deleteTrigger(x);
  });
  return api_state(t);
}

function api_logs(t, jobId, limit) {
  auth_(t);
  const sh = logSheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, 8).getDisplayValues()
    .filter(function (r) { return r[0] && (!jobId || r[2] === jobId); })
    .sort(function (a, b) { return a[1] < b[1] ? 1 : a[1] > b[1] ? -1 : 0; })   // الأحدث الأول
    .slice(0, Math.min(Number(limit) || 150, 500))
    .map(function (r) {
      const stale = r[5] === 'running' && isStale_(r[1]);
      return { id: r[0], time: r[1], job: r[2], source: r[3], action: r[4], status: stale ? 'stopped' : r[5],
        secs: r[6], summary: stale ? 'توقف التشغيل: تجاوز حد جوجل البالغ 6 دقائق' : r[7] };
    });
}

function api_logDetail(t, id) {
  auth_(t);
  const sh = logSheet_();
  const cell = sh.getRange('A:A').createTextFinder(String(id)).matchEntireCell(true).findNext();
  if (!cell) throw new Error('السجل غير موجود');
  const r = sh.getRange(cell.getRow(), 1, 1, 9).getDisplayValues()[0];
  const stale = r[5] === 'running' && isStale_(r[1]);
  return { id: r[0], time: r[1], job: r[2], source: r[3], action: r[4], status: stale ? 'stopped' : r[5], secs: r[6],
    summary: stale ? 'توقف التشغيل: تجاوز حد جوجل البالغ 6 دقائق، لذلك لم تُحفظ تفاصيله' : r[7], log: r[8] };
}

/* ---------- الإعدادات (Script Properties) ---------- */

function propType_(k) {
  if (SECRET_KEYS.indexOf(k) > -1) return 'secret';
  if (BOOL_KEYS.indexOf(k) > -1) return 'bool';
  if (k !== 'META_AD_ACCOUNT_ID' && /_ACC(OUNT)?_ID$/.test(k)) return 'account';
  if (/_DATE$/.test(k)) return 'date';
  return 'text';
}

function isStateKey_(k) {
  return /^APP_/.test(k) || isProtectedKey_(k);
}

/* حد Script Properties: القيمة الواحدة متزيدش عن 9KB، ولو زادت setProperty بيفشل *بعد* ما القيد اترحّل
 * فالعلامة متتحفظش والقيد يتكرر في التشغيل الجاي. fitJson_ بيشيل الأقدم لحد ما الحجم يدخل في الحد.
 * (كل الـ jobs بتبص على آخر 50 حركة بس، والحد ده بيشيل أكتر من 100 علامة حتى للمفاتيح الطويلة.) */
const PROP_MAX_BYTES = 8500;
function propBytes_(s) { return s.replace(/[^\x00-\x7f]/g, 'xxx').length; }
function fitJson_(val, maxBytes) {
  const max = maxBytes || PROP_MAX_BYTES;
  let s = JSON.stringify(val);
  if (Array.isArray(val)) {
    while (propBytes_(s) > max && val.length > 1) { val.splice(0, Math.max(1, Math.ceil(val.length / 20))); s = JSON.stringify(val); }
  } else if (val && typeof val === 'object') {
    const ks = Object.keys(val);
    while (propBytes_(s) > max && ks.length > 1) { ks.splice(0, Math.max(1, Math.ceil(ks.length / 20))).forEach(function (k) { delete val[k]; }); s = JSON.stringify(val); }
  }
  return s;
}

// علامات اللي اترحّل قبل كده: تعديلها أو مسحها ممكن يرحّل نفس القيد تاني
function isProtectedKey_(k) {
  if (STATE_KEYS.indexOf(k) > -1 || /PROCESSED$/.test(k) || /^PQ_Q_/.test(k)) return true;
  if (/^BOSTA_PAYOUT_/.test(k) && k !== 'BOSTA_PAYOUT_START_DATE' && k !== 'BOSTA_PAYOUT_ORDERS_URL') return true;
  if (/^KASHIER_PAYOUT_/.test(k) && k !== 'KASHIER_PAYOUT_START_DATE' && k !== 'KASHIER_PAYOUT_DRY_RUN') return true;
  return false;
}

function api_settings(t) {
  auth_(t);
  const all = PropertiesService.getScriptProperties().getProperties();
  const used = {};
  const mk = function (k) {
    used[k] = 1;
    const type = propType_(k);
    const v = all[k];
    return { key: k, type: type, dry: type === 'bool' ? dryRun_(k) : undefined, set: v !== undefined && v !== '', value: type === 'secret' ? '' : (v || '') };
  };

  const sections = [{ id: 'shared', name: 'إعدادات مشتركة (QBO + شوبيفاي)', name_en: 'Shared settings (QBO + Shopify)', items: SHARED_PROPS.map(mk) }]
    .concat(JOBS.filter(function (j) { return j.props.length; }).map(function (j) { return { id: j.id, name: j.name, name_en: j.name_en, items: j.props.map(mk), test: j.actions.filter(function (a) { return a.dry && !a.extra; })[0].fn,
      extra: j.actions.filter(function (a) { return a.extra; }).map(function (a) { return { fn: a.fn, label: a.label, label_en: a.label_en }; }), webhook: j.webhook ? webhookUrl_(j.webhook) : null }; }));

  const others = Object.keys(all).filter(function (k) { return !used[k] && !isStateKey_(k); }).sort().map(mk);
  const stateCount = Object.keys(all).filter(isStateKey_).length;
  return { sections: sections, others: others, stateCount: stateCount };
}

function api_saveSettings(t, changes) {
  auth_(t);
  const P = PropertiesService.getScriptProperties();
  let n = 0, qbo = false, shop = false;
  Object.keys(changes || {}).forEach(function (k) {
    if (!/^[A-Za-z0-9_\-]+$/.test(k) || /^APP_/.test(k)) throw new Error('اسم غير مسموح: ' + k);
    if (isProtectedKey_(k)) throw new Error(k + ': هذه من بيانات الحالة الداخلية (ما رُحّل من قبل)، ولا يمكن تعديلها من هنا حتى لا تتكرر القيود.');
    const v = changes[k];
    if (v === null) { P.deleteProperty(k); n++; }
    else if (propType_(k) === 'secret' && v === '') { return; }
    else { P.setProperty(k, String(v).trim()); n++; }
    if (/^QBO_(CLIENT|REFRESH|REALM)/.test(k)) qbo = true;
    if (k === 'SHOP' || /^CLIENT_/.test(k)) shop = true;
  });
  const c = CacheService.getScriptCache();
  if (qbo) c.removeAll(['QBO_ACCESS_TOKEN', 'qbo_access_token']);
  if (shop) c.remove('shopify_access_token');
  return { saved: n };
}

function api_qboAccounts(t) {
  auth_(t);
  const q = "select * from Account where Active = true maxresults 1000";
  const r = UrlFetchApp.fetch('https://quickbooks.api.intuit.com/v3/company/' + req_('QBO_REALM_ID') +
    '/query?minorversion=70&query=' + encodeURIComponent(q), {
    headers: { Authorization: 'Bearer ' + getQboToken_(), Accept: 'application/json' },
    muteHttpExceptions: true
  });
  if (r.getResponseCode() >= 300) throw new Error('QBO ' + r.getResponseCode() + ': ' + r.getContentText().substring(0, 300));
  return ((JSON.parse(r.getContentText()).QueryResponse || {}).Account || [])
    .map(function (a) { return { id: a.Id, name: a.FullyQualifiedName || a.Name, type: a.AccountType }; })
    .sort(function (a, b) { return a.name < b.name ? -1 : 1; });
}

/* ---------- فحص الاتصالات (قراية بس، مفيش أي ترحيل) ---------- */
function hc_(id, name, nameEn, fn) {
  const r = { id: id, name: name, name_en: nameEn, status: 'ok', msg: '', fix: '', fix_en: '' };
  try {
    const o = fn() || {};
    r.status = o.status || 'ok'; r.msg = o.msg || ''; r.fix = o.fix || ''; r.fix_en = o.fix_en || '';
  } catch (err) {
    r.status = 'error';
    r.msg = String((err && err.message) || err).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').substring(0, 220);
  }
  return r;
}
function hcGet_(url, headers) {
  const res = UrlFetchApp.fetch(url, { headers: headers || {}, muteHttpExceptions: true });
  return { code: res.getResponseCode(), text: res.getContentText().replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').substring(0, 200) };
}
function hcFix_(r, ar, en) { if (r.status !== 'ok') { r.fix = r.fix || ar; r.fix_en = r.fix_en || en; } return r; }

function api_healthCheck(t) {
  auth_(t);
  return healthRun_();
}
function healthRun_() {
  const P = PropertiesService.getScriptProperties();
  const all = P.getProperties();
  const out = [];

  out.push(hcFix_(hc_('qbo', 'كويك بوكس', 'QuickBooks', function () {
    const realm = req_('QBO_REALM_ID');
    const res = UrlFetchApp.fetch('https://quickbooks.api.intuit.com/v3/company/' + realm + '/companyinfo/' + realm + '?minorversion=70',
      { headers: { Authorization: 'Bearer ' + getQboToken_(), Accept: 'application/json' }, muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return { status: 'error', msg: 'HTTP ' + res.getResponseCode() + ': ' + res.getContentText().substring(0, 200) };
    const c = JSON.parse(res.getContentText()).CompanyInfo, made = String((c.MetaData || {}).CreateTime || '').substring(0, 10);
    // الاسم لوحده مش كفاية: ممكن شركة قديمة يبقى ليها نفس الاسم
    return { msg: c.CompanyName + ' · رقم الشركة ' + realm + (made ? ' · أُنشئت ' + made : '') };
  }), 'أعد ربط كويك بوكس، وضع QBO_REFRESH_TOKEN الجديد في الإعدادات.', 'Reconnect QuickBooks and paste the new QBO_REFRESH_TOKEN in Settings.'));

  if (out[0].status === 'ok') out.push(hc_('accounts', 'الحسابات المحفوظة', 'Saved accounts', function () {
    const bad = accountsCheck_(all).filter(function (a) { return a.status === 'missing' || a.status === 'type'; });
    const gone = bad.filter(function (a) { return a.status === 'missing'; }), names = bad.map(function (a) { return a.key || a.label; }).join(', ');
    if (!bad.length) return { msg: 'كل الحسابات المحفوظة موجودة في هذه الشركة' };
    return { status: gone.length ? 'error' : 'warn', msg: names,
      fix: gone.length ? gone.length + ' من الحسابات المحفوظة غير موجودة في شركة QuickBooks المرتبطة. افتح "راجع الحسابات" واخترها من جديد.' : bad.length + ' من الحسابات نوعها غير مناسب. راجعها من "راجع الحسابات".',
      fix_en: gone.length ? gone.length + ' saved accounts don’t exist in the connected QuickBooks company. Open “Review accounts” and pick them again.' : bad.length + ' accounts have an unexpected type. Check them in “Review accounts”.' };
  }));

  out.push(hcFix_(hc_('shopify', 'شوبيفاي', 'Shopify', function () {
    return { msg: pqShopify_('{ shop { name } }').data.shop.name };
  }), 'أدخل CLIENT_ID و CLIENT_SECRET الصحيحين لتطبيق شوبيفاي، ثم جرّب زر "فحص اتصال شوبيفاي".', 'Set the Shopify app’s correct CLIENT_ID and CLIENT_SECRET, then use “Check Shopify connection”.'));

  out.push(hcFix_(hc_('bosta', 'بوسطة', 'Bosta', function () {
    const base = req_('BOSTA_FEES_URL').split('?')[0];
    const r = hcGet_(base + '?page=1&pageSize=1', bostaHeaders_());
    return r.code === 200 ? { msg: 'API OK' } : { status: 'error', msg: 'HTTP ' + r.code + ': ' + r.text };
  }), 'أدخل مفتاح API جديدًا في BOSTA_API_KEY من لوحة بوسطة.', 'Paste a new API key from the Bosta dashboard into BOSTA_API_KEY.'));

  out.push(hcFix_(hc_('kashier', 'كاشير', 'Kashier', function () {
    const res = kashierGet_(req_('KASHIER_API_URL'));
    const code = res.getResponseCode();
    return code === 200 ? { msg: 'API OK' } : { status: 'error', msg: 'HTTP ' + code };
  }), 'احصل على رمز وصول جديد من لوحة كاشير وضعه في KASHIER_API_KEY.', 'Get a new token from the Kashier dashboard and paste it into KASHIER_API_KEY.'));

  out.push(hc_('meta', 'ميتا', 'Meta', function () {
    const acc = req_('META_AD_ACCOUNT_ID'), tok = req_('META_TOKEN');
    const a = hcGet_('https://graph.facebook.com/' + APP.META_VERSION + '/act_' + acc + '?fields=name&access_token=' + encodeURIComponent(tok));
    if (a.code !== 200) return { status: 'error', msg: 'HTTP ' + a.code + ': ' + a.text.replace(tok, '***'),
      fix: 'رمز الوصول مرفوض: أدخل META_TOKEN جديدًا.', fix_en: 'The token was rejected: paste a new META_TOKEN.' };
    const ins = hcGet_('https://graph.facebook.com/' + APP.META_VERSION + '/act_' + acc + '/insights?date_preset=yesterday&fields=spend&access_token=' + encodeURIComponent(tok));
    if (ins.code !== 200) return { status: 'error', msg: 'Token OK · insights: HTTP ' + ins.code + ': ' + ins.text.split(tok).join('***').substring(0, 160),
      fix: 'لا يستطيع رمز الوصول قراءة المصروف: أنشئ رمزًا جديدًا لـ System User "QBO integration" بصلاحية ads_read.', fix_en: 'The token can’t read spend: generate a new token for the “QBO integration” system user with ads_read.' };
    if (!all.QBO_META_EXPENSE_ACCOUNT_ID) return { status: 'warn', msg: 'Token OK · insights ✓ · QBO_META_EXPENSE_ACCOUNT_ID missing',
      fix: 'حدد حساب مصروف إعلانات ميتا في الإعدادات ← ميتا.', fix_en: 'Set the Meta ads expense account in Settings → Meta.' };
    return { msg: 'Token OK · insights ✓' };
  }));

  out.push(hcFix_(hc_('sheets', 'جداول جوجل', 'Google Sheets', function () {
    const notes = [];
    const po = SpreadsheetApp.openById(req_('SPREAD_SHEET_ID'));
    if (!po.getSheetByName('PO')) notes.push('"' + po.getName() + '": PO tab will be created on the first run');
    else notes.push('PO ✓');
    const gs = SpreadsheetApp.openById(req_('SPREAD_SHEET_ID2')), ago = function (n) { return Utilities.formatDate(new Date(Date.now() - n * 864e5), APP.TZ, 'yyyy-MM-dd'); };
    // آخر تاريخ في عمود التاريخ (بنفس قراءة سكريبت جوجل أدز). null = الورقة غير موجودة
    const newest = function (tab, col) {
      const g = gs.getSheetByName(tab);
      if (!g) return null;
      return g.getDataRange().getValues().reduce(function (m, r) {
        const d = gadsDay_(r[col], String(r[col]), APP.TZ);
        return /^\d{4}-\d{2}-\d{2}$/.test(d) && d > m ? d : m;
      }, '');
    };
    const spend = newest('GADS', 0), tx = newest('GADS_TX', 0);
    if (spend === null || tx === null) return { status: 'error', msg: 'SPREAD_SHEET_ID2: tab "' + (spend === null ? 'GADS' : 'GADS_TX') + '" missing' };
    notes.push('GADS ✓ (' + (spend || '?') + ')', 'GADS_TX ✓ (' + (tx || '?') + ')');
    if (spend < ago(3)) return { status: 'warn', msg: notes.join(' · '),
      fix: 'آخر مصروف في ورقة GADS بتاريخ ' + (spend || '؟') + '. تأكد أن السكريبت داخل حساب إعلانات جوجل ما زال يعمل كل يوم.', fix_en: 'The newest spend in GADS is ' + (spend || '?') + '. Check that the script in the Google Ads account still runs daily.' };
    if (tx < ago(40)) return { status: 'warn', msg: notes.join(' · '),
      fix: 'آخر حركة في ورقة GADS_TX بتاريخ ' + (tx || '؟') + '. الصق فيها تقرير الفوترة الجديد من جوجل حتى تُرحَّل الدفعات.', fix_en: 'The newest row in GADS_TX is ' + (tx || '?') + '. Paste a new Google billing report so payments are posted.' };
    return { msg: notes.join(' · ') };
  }), 'تأكد من SPREAD_SHEET_ID و SPREAD_SHEET_ID2 ومن أن للحساب صلاحية عليهما.', 'Check SPREAD_SHEET_ID and SPREAD_SHEET_ID2 and that this account can open them.'));

  out.push(hc_('setup', 'الإعدادات العامة', 'General setup', function () {
    const trig = ScriptApp.getProjectTriggers().filter(function (x) { return x.getHandlerFunction() !== HEALTH_TRIGGER.fn; }).length;
    const dry = BOOL_KEYS.filter(dryRun_);
    const msg = 'GO_LIVE_DATE: ' + (all.GO_LIVE_DATE || '—') + ' · schedules: ' + trig + (dry.length ? ' · dry: ' + dry.join(', ') : '');
    if (!all.GO_LIVE_DATE) return { status: 'warn', msg: msg, fix: 'حدد GO_LIVE_DATE في الإعدادات المشتركة.', fix_en: 'Set GO_LIVE_DATE in the shared settings.' };
    const payList = JSON.parse(all.PAYROLL_ITEMS || '[]'), payMissing = payList.length ? payMissing_(all, payList) : [];
    if (payMissing.length) return { status: 'warn', msg: msg + ' · payroll accounts missing: ' + payMissing.length,
      fix: 'ناقص ' + payMissing.length + ' من حسابات الرواتب والإيجارات: أدخلها من صفحة الرواتب ← "حسابات كويك بوكس".',
      fix_en: payMissing.length + ' payroll & rent accounts missing: fill them in the Payroll tab → “QuickBooks accounts”.' };
    const alexMissing = all.ALEX_SHEET_ID ? ['QBO_CASH_ACCOUNT_ID', 'QBO_COD_ACCOUNT_ID', 'QBO_ALEX_SHIPPING_ACCOUNT_ID'].filter(function (k) { return !all[k]; }) : [];
    if (alexMissing.length) return { status: 'warn', msg: msg + ' · Alex accounts missing: ' + alexMissing.join(', '),
      fix: 'ينقص صندوق إسكندرية: ' + alexMissing.join('، ') + '. أدخلها من الإعدادات ← مندوب إسكندرية.',
      fix_en: 'Alex cash box is missing: ' + alexMissing.join(', ') + '. Set them in Settings → Alexandria rider.' };
    if (!trig) return { status: 'warn', msg: msg, fix: 'لا يوجد أي موعد مفعّل: فعّل المواعيد من الرئيسية بعد أن تعمل الاتصالات.', fix_en: 'No schedules are on: turn them on from the overview once the connections are OK.' };
    return { msg: msg };
  }));

  const res = { time: nowStr_(), checks: out };
  P.setProperty('APP_HEALTH', JSON.stringify(res));
  return res;
}

/* ---------- الحسابات المحفوظة: موجودة في الشركة المربوطة؟ ونوعها مناسب؟ ----------
 * رقم الحساب بيتغير من شركة لشركة، والرقم القديم ممكن يطلع حساب تاني خالص، فالواجهة بتعرض الاسم جنب كل إعداد. */
const ACC_EXP = ['Expense', 'Other Expense', 'Cost of Goods Sold'];
const ACC_TYPES = {
  QBO_CASH_ACCOUNT_ID: ['Bank'], QBO_BANK_ACCOUNT_ID: ['Bank'], QBO_META_PAYMENT_ACCOUNT_ID: ['Bank', 'Credit Card', 'Equity', 'Other Current Liability'],
  QBO_UNDEPOSITED_FUNDS_ACCOUNT_ID: ['Other Current Asset'], QBO_COD_ACCOUNT_ID: ['Bank', 'Other Current Asset'], QBO_INVENTORY_ASSET_ACCOUNT_ID: ['Other Current Asset'], QBO_ASSET_ACCOUNT_ID: ['Other Current Asset'],
  QBO_PAYROLL_PAYABLE_ACCOUNT_ID: ['Other Current Liability'],
  QBO_ADVANCES_ACCOUNT_ID: ['Other Current Asset', 'Other Asset'], QBO_INCOME_ACCOUNT_ID: ['Income', 'Other Income'],
  QBO_GADS_EXPENSE_ACCOUNT_ID: ACC_EXP, QBO_META_EXPENSE_ACCOUNT_ID: ACC_EXP, QBO_BOSTA_FEES_ACCOUNT_ID: ACC_EXP, KASHIER_FEES_ACC_ID: ACC_EXP,
  QBO_EXPENSE_ACCOUNT_ID: ACC_EXP, QBO_RENT_EXPENSE_ACCOUNT_ID: ACC_EXP, QBO_SALARY_EXPENSE_ACCOUNT_ID: ACC_EXP, QBO_ALEX_SHIPPING_ACCOUNT_ID: ACC_EXP,
  QBO_STOCK_OPENING_ACCOUNT_ID: ['Equity'], QBO_STOCK_ADJUST_ACCOUNT_ID: ACC_EXP,
  QBO_NOON_CLEARING_ACCOUNT_ID: ['Other Current Asset'], QBO_NOON_FEES_ACCOUNT_ID: ACC_EXP, QBO_NOON_ADS_ACCOUNT_ID: ACC_EXP
};
function accountsCheck_(all) {
  const by = {}, out = [];
  qboAll_('Account', 'Active = true').forEach(function (a) { by[a.Id] = a; });
  const add = function (job, key, label, id, types) {
    const a = by[id];
    out.push({ job: job, key: key, label: label, id: id || '', name: a ? a.FullyQualifiedName || a.Name : '', type: a ? a.AccountType : '',
      status: !id ? 'empty' : !a ? 'missing' : types && types.indexOf(a.AccountType) < 0 ? 'type' : 'ok' });
  };
  [{ id: 'shared', props: SHARED_PROPS }].concat(JOBS).forEach(function (j) {
    j.props.forEach(function (k) { if (propType_(k) === 'account') add(j.id, k, '', all[k], ACC_TYPES[k]); });
  });
  return out;
}
function api_accountsCheck(t) {
  auth_(t);
  return accountsCheck_(PropertiesService.getScriptProperties().getProperties());
}

function api_testConnections(t) {
  auth_(t);
  const out = {};
  try {
    const r = UrlFetchApp.fetch('https://quickbooks.api.intuit.com/v3/company/' + req_('QBO_REALM_ID') +
      '/companyinfo/' + req_('QBO_REALM_ID') + '?minorversion=70', {
      headers: { Authorization: 'Bearer ' + getQboToken_(), Accept: 'application/json' }, muteHttpExceptions: true
    });
    out.qbo = r.getResponseCode() === 200
      ? 'متصل: ' + JSON.parse(r.getContentText()).CompanyInfo.CompanyName
      : 'خطأ ' + r.getResponseCode() + ': ' + r.getContentText().substring(0, 200);
  } catch (err) { out.qbo = 'خطأ: ' + err; }
  try {
    out.shopify = 'متصل: ' + pqShopify_('{ shop { name } }').data.shop.name;
  } catch (err) { out.shopify = 'خطأ: ' + err; }
  return out;
}

// ---------- مسح الخصائص غير المطلوبة ----------
// بيتمسح أي مفتاح مش في الإعدادات (المشتركة + إعدادات كل سكريبت) ومش من بيانات الحالة.
// بيانات الحالة (اللي اترحّل قبل كده، الجلسات، السجل) عمرها ما بتتمسح عشان القيود ما تتكررش.
const STATE_KEYS = ['PROCESSED', 'GADS_DAYS_PROCESSED', 'GADS_TX_PROCESSED', 'GADS_DAY_AMOUNTS', 'META_CHARGES_PROCESSED',
  'META_INVOICES_PROCESSED', 'META_DAYS_PROCESSED', 'META_DAY_AMOUNTS', 'META_TX_PROCESSED', 'PAYROLL_ITEMS', 'PAYROLL_POSTED', 'PAYROLL_REV', 'PAYROLL_ADV_HIST', 'ALEX_POSTED', 'ALEX_HIST',
  'CASH_COUNTS', 'STOCK_OPENING', 'NOON_POSTED', 'NOON_HELD', 'NOON_RETURNS'];

function keepProp_(k) {
  if (/^APP_/.test(k)) return true;                                   // كلمة السر والجلسات والسجل والمواعيد
  if (STATE_KEYS.indexOf(k) > -1) return true;
  if (/^BOSTA_PAYOUT_/.test(k) || /^KASHIER_PAYOUT_/.test(k)) return true;   // تحويلات اترحّلت + إعداداتها
  if (SHARED_PROPS.indexOf(k) > -1) return true;
  return JOBS.some(function (j) { return j.props.indexOf(k) > -1; });
}

function api_cleanupProps(t, apply) {
  auth_(t);
  const P = PropertiesService.getScriptProperties();
  const extra = Object.keys(P.getProperties()).filter(function (k) { return !keepProp_(k); }).sort();
  if (apply) extra.forEach(function (k) { P.deleteProperty(k); });
  return { keys: extra, deleted: !!apply };
}

// استيراد الإعدادات من المشاريع القديمة (JSON من exportAllProps)
function api_importProps(t, text, overwrite) {
  auth_(t);
  text = String(text || '').trim();
  const m = text.match(/[-\w]{25,}/);
  if (text.charAt(0) !== '{' && m) text = DriveApp.getFileById(m[0]).getBlob().getDataAsString();

  let obj;
  try { obj = JSON.parse(text); } catch (err) { throw new Error('النص ليس JSON صحيحًا'); }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('النص ليس JSON صحيحًا');

  // مشروع المشتريات القديم كان بيستخدم CLIENT_ID_QBO / CLIENT_SECRET_QBO
  if (obj.CLIENT_ID_QBO && !obj.QBO_CLIENT_ID) obj.QBO_CLIENT_ID = obj.CLIENT_ID_QBO;
  if (obj.CLIENT_SECRET_QBO && !obj.QBO_CLIENT_SECRET) obj.QBO_CLIENT_SECRET = obj.CLIENT_SECRET_QBO;

  const P = PropertiesService.getScriptProperties();
  const cur = P.getProperties();
  const res = { added: 0, overwritten: [], skipped: [] };
  const toSet = {};

  // بيانات الدخول تتنقل كمجموعة واحدة عشان الـ refresh token يفضل مع نفس الـ client id
  [['QBO_CLIENT_ID', 'QBO_CLIENT_SECRET', 'QBO_REFRESH_TOKEN', 'QBO_REALM_ID'],
   ['SHOP', 'CLIENT_ID', 'CLIENT_SECRET']].forEach(function (grp) {
    if (!grp.some(function (k) { return obj[k]; })) return;
    const exists = grp.some(function (k) { return cur[k]; });
    grp.forEach(function (k) {
      if (obj[k] === undefined) return;
      if (exists && !overwrite) { if (cur[k] !== obj[k]) res.skipped.push(k); }
      else { if (cur[k] && cur[k] !== obj[k]) res.overwritten.push(k); else if (!cur[k]) res.added++; toSet[k] = obj[k]; }
      delete obj[k];
    });
  });

  Object.keys(obj).forEach(function (k) {
    if (/^APP_/.test(k) || !/^[A-Za-z0-9_\-]+$/.test(k)) return;
    const v = String(obj[k]);
    if (cur[k] === undefined) { toSet[k] = v; res.added++; }
    else if (cur[k] === v) return;
    else if (overwrite) { toSet[k] = v; res.overwritten.push(k); }
    else res.skipped.push(k);
  });

  P.setProperties(toSet, false);
  CacheService.getScriptCache().removeAll(['QBO_ACCESS_TOKEN', 'qbo_access_token', 'shopify_access_token']);
  return res;
}
