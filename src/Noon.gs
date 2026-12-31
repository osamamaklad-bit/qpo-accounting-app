/*********************************************************
 * Noon.gs — كشف معاملات نون (ملف CSV يرفعه المستخدم) ← قيود QBO
 *
 * الإيراد يأتي من شوبيفاي وحده (رابط QuickBooks يضعه في الأموال غير المودعة). هذا الملف لا يسجل إيرادًا ولا يحرّك مخزونًا.
 *
 * قيد واحد لكل حوالة من نون (مثل بوسطة وكاشير)، يجمع كل الكشوف التي تغطيها، بتاريخ الحوالة ورقم NP-:
 *   مدين نون:                بصافي الحوالة
 *   مدين مصروف الرسوم:       العمولة والشحن وغيرهما (وفرق القروش)
 *   مدين مصروف الإعلانات
 *   دائن الأموال غير المودعة: سطر لكل طلب مطابق في شوبيفاي (والمرتجع بالعكس)
 * دخول المبلغ إلى البنك لا يُرحَّل من هنا: يُسجَّل من كشف البنك (مدين البنك / دائن نون). نبحث عنه في QBO للمتابعة فقط.
 * الكشف الذي لم تصل حوالته ينتظر: لا يُسجَّل منه شيء.
 *
 * الطلب غير المطابق لا يوقف القيد: ينقص من سطر نون، ويبقى في NOON_HELD حتى يُصحَّح في شوبيفاي (قيد مستقل لاحقًا)
 * أو يقول المستخدم إنه سوّاه بنفسه. فرصيد نون في QBO = حوالات لم تُسجَّل من كشف البنك - الطلبات المعلقة.
 *
 * البدء: كشف قبل GO_LIVE_DATE من الرصيد الافتتاحي لنون، ولا يدخل القيد ولو وصلت حوالته بعده.
 * وطلب أُنشئ في شوبيفاي قبله تُسجَّل رسومه ولا يُنقل بيعه، لأن بيعه في الرصيد الافتتاحي.
 *
 * منع التكرار: NOON_POSTED ثم رقم المستند في QBO.
 *   حوالة: 'P|تاريخ|مبلغ|n' = [رقم حركة البنك أو '-', المبلغ, التاريخ, رقم القيد أو '-', عدد الكشوف]، وكشوفها: رقم الكشف = [رقم القيد, الصافي, التاريخ]
 *********************************************************/

const NOON = { POSTED: 'NOON_POSTED', HELD: 'NOON_HELD', RETURNS: 'NOON_RETURNS', DRY: 'NOON_DRY_RUN', MAX_MS: 270000, TOL: 0.05,
  ACCOUNTS: ['QBO_NOON_CLEARING_ACCOUNT_ID', 'QBO_UNDEPOSITED_FUNDS_ACCOUNT_ID', 'QBO_NOON_FEES_ACCOUNT_ID', 'QBO_BANK_ACCOUNT_ID'] };
// أعمدة المبالغ في ملف نون ← مكانها في القيد
const NOON_COLS = {
  'Net Proceeds': 'sale', 'Referral Fee including VAT': 'comm', 'Fullfilment & Logistics Fees including VAT': 'ship', 'Shipping Credits including VAT': 'ship',
  'Other Order Fees including VAT': 'other', 'Order Subsidies including VAT': 'other', 'Non-Order Fees including VAT': 'non', 'Non-Order Subsidies including VAT': 'non',
  'Others including VAT': 'pay'
};
const NOON_WHY = {
  missing: 'غير موجود في شوبيفاي بوسم Noon', dupe: 'رقمه مكرر في أكثر من طلب في شوبيفاي', unpaid: 'غير مدفوع أو ملغى في شوبيفاي',
  amount: 'مبلغه في شوبيفاي مختلف', norefund: 'مرتجع في نون ولم يُسجَّل استرداده في شوبيفاي', refund: 'مبلغ الاسترداد في شوبيفاي مختلف',
  oldreturn: 'مرتجع لطلب بيع قبل تاريخ البدء', unknown: 'حركة من نوع غير معروف'
};

/* ---------- قراءة الملف ---------- */
function noonCsv_(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  text = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (q) {
      if (c !== '"') cell += c;
      else if (text.charAt(i + 1) === '"') { cell += '"'; i++; }
      else q = false;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(function (r) { return r.some(function (x) { return x.trim(); }); });
}

// كل صف يدخل كشفًا أو تحويلًا، ومجموع أعمدته يساوي Total، وإلا رُفض الملف كله
function noonParse_(text) {
  const rows = noonCsv_(text), head = (rows[0] || []).map(function (h) { return h.trim(); }), at = {};
  head.forEach(function (h, i) { at[h] = i; });
  const need = ['Reference Nr', 'Order Nr', 'Order Date', 'Transaction Date', 'Title', 'Transaction Type', 'Currency', 'Total'].concat(Object.keys(NOON_COLS));
  const lost = need.filter(function (h) { return at[h] === undefined; });
  if (lost.length) throw new Error('هذا ليس ملف معاملات نون (Transaction View، بصيغة CSV)، أو تغيّرت أعمدته. الناقص: ' + lost.slice(0, 3).join('، '));
  const money = head.map(function (h, i) { return i; }).slice(at.Currency + 1).filter(function (i) { return i !== at.Total && head[i]; });

  const st = {}, payouts = [], problems = [], seen = {};
  rows.slice(1).forEach(function (r, n) {
    const get = function (h) { return String(r[at[h]] || '').trim(); }, where = 'الصف ' + (n + 2) + ' في الملف: ';
    const num = function (i) {
      const s = String(r[i] === undefined ? '' : r[i]).trim(), v = Number(s);
      if (s === '' || isNaN(v)) throw new Error(where + 'المبلغ "' + s + '" ليس رقمًا');
      return v;
    };
    const ref = get('Reference Nr'), date = get('Transaction Date'), type = get('Transaction Type'), order = get('Order Nr'), title = get('Title'), total = payR2_(num(at.Total));
    if (get('Currency') !== APP.CURRENCY) throw new Error(where + 'العملة ' + get('Currency') + ' وليست ' + APP.CURRENCY);
    if (!ref || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(where + 'رقم الكشف أو التاريخ غير مقروء. ارفع الملف كما نزل من نون، دون فتحه وحفظه في إكسل.');
    const v = { sale: 0, comm: 0, ship: 0, other: 0, non: 0, pay: 0, odd: 0 };
    money.forEach(function (i) { v[NOON_COLS[head[i]] || 'odd'] += num(i); });
    Object.keys(v).forEach(function (k) { v[k] = payR2_(v[k]); });
    if (Math.abs(payR2_(v.sale + v.comm + v.ship + v.other + v.non + v.pay + v.odd - total)) > 0.01) throw new Error(where + 'مجموع الأعمدة لا يساوي الإجمالي ' + total);

    if (type === 'payment') {
      if (total >= 0 || total !== v.pay) { problems.push('تحويل نون بتاريخ ' + date + ' بمبلغ ' + (-total) + ' ليس تحويلًا عاديًا إلى حسابكم، ولم يُرحَّل. سجّله يدويًا.'); return; }
      const base = date + '|' + (-total).toFixed(2);
      seen[base] = (seen[base] || 0) + 1;
      payouts.push({ key: 'P|' + base + '|' + seen[base], n: seen[base], date: date, amount: -total });
      return;
    }
    const s = st[ref] = st[ref] || { id: ref, date: date, rows: 0, net: 0, comm: 0, ship: 0, other: 0, ads: 0, orders: {}, bad: '' };
    if (date > s.date) s.date = date;
    s.rows++; s.net += total;
    if (v.pay || v.odd || (v.sale && !/^(?!NA$)\w{2,}$/i.test(order))) s.bad = 'فيه مبلغ من نوع غير معروف (' + (title || type) + ')';
    s.comm += v.comm; s.ship += v.ship; s.other += v.other;
    s[/advertis/i.test(title) ? 'ads' : 'other'] += v.non;
    if (v.sale) {
      const kind = type === 'order' && v.sale > 0 ? 'S' : type === 'order_update' && v.sale < 0 ? 'R' : 'U', id = order.toUpperCase() + '|' + ref + '|' + kind;
      const o = s.orders[id] = s.orders[id] || { id: id, o: order.toUpperCase(), s: ref, k: kind, a: 0, d: get('Order Date') };
      o.a += v.sale;   // بإشارته: البيع موجب والمرتجع سالب
    }
  });
  const statements = Object.keys(st).map(function (k) {
    const s = st[k];
    ['net', 'comm', 'ship', 'other', 'ads'].forEach(function (f) { s[f] = payR2_(s[f]); });
    s.orders = Object.keys(s.orders).map(function (id) { const o = s.orders[id]; o.a = payR2_(o.a); return o; });
    return s;
  });
  const asc = function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; };
  if (!statements.length && !payouts.length) throw new Error('لا توجد حركات في هذا الملف.');
  return { statements: statements.sort(asc), payouts: payouts.sort(asc), problems: problems };
}

/* ---------- أي كشوف غطّاها كل تحويل؟ ----------
 * التحويل يغطي أقدم الكشوف غير المدفوعة، وقد يتبع عدة كشوف أو يتأخر أسبوعًا. ما بقي بعد آخر تحويل = المستحق على نون.
 * owed = null إذا كان آخر تحويل لا يطابق الكشوف المعروفة. */
function noonChain_(statements, payouts) {
  let k = 0, ok = true;
  payouts.forEach(function (p) {
    p.covers = null;
    // البداية من أقدم كشف غير مدفوع، أو من كشف بعده إذا نقص من الملف كشف قديم
    for (let from = k; from < statements.length && !p.covers; from++) {
      let sum = 0;
      for (let j = from; j < statements.length && statements[j].date <= p.date; j++) {
        sum = payR2_(sum + statements[j].net);
        if (!sum || Math.abs(payR2_(sum - p.amount)) > NOON.TOL) continue;
        p.covers = statements.slice(from, j + 1).map(function (s) { return s.id; });
        k = j + 1;
        break;
      }
    }
    ok = !!p.covers;
  });
  return ok ? payR2_(statements.slice(k).reduce(function (s, x) { return s + x.net; }, 0)) : null;
}

/* ---------- شوبيفاي (قراءة فقط) ---------- */
function noonShopify_(from) {
  const by = {}, all = [];
  let after = null, more = true;
  while (more) {
    let c;
    try {
      c = pqShopify_(`query NoonOrders($after: String, $q: String) { orders(first: 100, after: $after, query: $q, sortKey: CREATED_AT) {
        pageInfo { hasNextPage endCursor }
        nodes { name createdAt poNumber note displayFinancialStatus totalPriceSet { shopMoney { amount } } totalRefundedSet { shopMoney { amount } } } } }`,
      { after: after, q: "tag:Noon created_at:>='" + from + "T00:00:00Z'" }).data.orders;
    } catch (e) {
      if (/access denied|ACCESS_DENIED|read_orders/i.test(String(e))) throw new Error('تطبيق شوبيفاي المرتبط لا يملك صلاحية قراءة الطلبات (read_orders). أضفها إلى التطبيق في شوبيفاي ثم أعد المحاولة.');
      throw e;
    }
    c.nodes.forEach(function (n) {
      const nr = String(n.poNumber || '').trim() || (String(n.note || '').match(/noon order\s+(\w+)/i) || [])[1] || '';
      const o = { name: n.name, nr: nr.toUpperCase(), day: Utilities.formatDate(new Date(n.createdAt), APP.TZ, 'yyyy-MM-dd'), st: n.displayFinancialStatus,
        total: payR2_(n.totalPriceSet.shopMoney.amount), back: payR2_(n.totalRefundedSet.shopMoney.amount) };
      all.push(o);
      if (nr) (by[o.nr] = by[o.nr] || []).push(o);
    });
    more = c.pageInfo.hasNextPage;
    after = c.pageInfo.endCursor;
  }
  return { by: by, all: all };
}

// يضع لكل حركة طلب: do = move (يُنقل) أو open (من الرصيد الافتتاحي) أو hold (معلق، والسبب في w)
function noonMatch_(rows, shop, returned) {
  const go = goLive_(), groups = {};
  rows.forEach(function (r) { const g = r.o + '|' + r.k; (groups[g] = groups[g] || []).push(r); });
  Object.keys(groups).forEach(function (g) {
    const list = groups[g], r = list[0], found = shop.by[r.o] || [], s = found[0];
    const sum = Math.abs(payR2_(list.reduce(function (x, y) { return x + y.a; }, 0)));   // أصناف الطلب قد تتوزع على كشفين
    const old = s ? s.day < go : !!r.d && r.d < go, paid = s && ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'].indexOf(s.st) > -1;
    let w = '';
    if (r.k === 'U') w = 'unknown';
    else if (found.length > 1) w = 'dupe';
    else if (old) w = r.k === 'S' ? 'open' : 'oldreturn';
    else if (!s) w = 'missing';
    else if (r.k === 'S') w = !paid ? 'unpaid' : Math.abs(s.total - sum) > 0.01 ? 'amount' : '';
    else w = !s.back ? 'norefund' : Math.abs(payR2_(s.back - (returned[r.o] || 0) - sum)) > 0.01 ? 'refund' : '';
    list.forEach(function (x) {
      x.do = !w ? 'move' : w === 'open' ? 'open' : 'hold';
      x.w = x.do === 'hold' ? w : '';
      x.n = s ? s.name : '';
      x.sa = s && found.length === 1 ? (r.k === 'S' ? s.total : s.back) : null;
    });
  });
}

/* ---------- القيود ---------- */
function noonLines_(acc, from, to, amount, desc) {   // amount سالب = الاتجاه المعاكس
  if (!payR2_(amount)) return [];
  const a = Math.abs(amount), d = amount > 0 ? to : from, c = amount > 0 ? from : to;
  return [payLine_('Debit', d, a, desc), payLine_('Credit', c, a, desc)];
}
function noonMoveLines_(acc, r) {
  return noonLines_(acc, acc.undep, acc.noon, r.a, noonDesc_(r));
}
function noonDesc_(r) { return (r.k === 'S' ? 'بيع' : 'مرتجع') + ' نون ' + r.o + (r.n ? ' (' + r.n + ')' : '') + ' | ' + r.s; }
function noonDelta_(acc, lines) {   // أثر السطور على حساب نون
  return payR2_(lines.reduce(function (s, l) {
    const x = l.JournalEntryLineDetail;
    return s + (x && x.AccountRef.value === acc.noon ? (x.PostingType === 'Debit' ? 1 : -1) * Number(l.Amount) : 0);
  }, 0));
}
// قيد الحوالة: st = كشوفها التي بعد تاريخ البدء، moves = طلباتها المطابقة، old = صافي كشوفها التي في الرصيد الافتتاحي
function noonPayoutJe_(acc, p, st, moves, old) {
  const sum = function (f) { return payR2_(st.reduce(function (x, s) { return x + s[f]; }, 0)); }, L = [];
  const add = function (account, amount, desc) { amount = payR2_(amount); if (amount) L.push(payLine_(amount > 0 ? 'Debit' : 'Credit', account, Math.abs(amount), desc)); };
  const cost = { comm: -sum('comm'), ship: -sum('ship'), other: -sum('other'), ads: -sum('ads') }, diff = st.length ? payR2_(p.amount - old - sum('net')) : 0;
  const sold = moves.reduce(function (x, r) { return x + r.a; }, 0);
  add(acc.noon, sold - cost.comm - cost.ship - cost.other - cost.ads + diff, 'صافي حوالة نون ' + p.date + ' | كشوف: ' + st.length);
  add(acc.fees, cost.comm, 'عمولة نون');
  add(acc.fees, cost.ship, 'شحن وتجهيز نون بعد خصم ما حُصّل من العميل');
  add(acc.fees, cost.other, 'رسوم نون الأخرى');
  add(acc.ads, cost.ads, 'إعلانات نون بعد خصم الدعم');
  add(acc.fees, -diff, 'فرق تقريب نون');
  moves.forEach(function (r) { add(acc.undep, -r.a, noonDesc_(r)); });
  return { DocNumber: 'NP-' + p.date.slice(2).replace(/-/g, '') + '-' + Math.round(p.amount * 100) + (p.n > 1 ? '-' + p.n : ''), TxnDate: p.date,
    PrivateNote: 'PetFriend Noon payout ' + p.key + ' | ' + st.map(function (s) { return s.id; }).join(' '), Line: L };
}
function noonLateJe_(acc, r) {
  return { DocNumber: r.o.slice(-13) + '-' + r.k + r.s.slice(-6), TxnDate: todayCairo_(), PrivateNote: 'PetFriend Noon order ' + r.id, Line: noonMoveLines_(acc, r) };
}

/* هل سُجّل تحويل نون من كشف البنك؟ المبلغ نفسه في الأيام نفسها.
 * مقابل حساب نون = found. إلى البنك مقابل حساب آخر = bank، وننبه المستخدم. وإلا = wait. قراءة فقط. */
function noonBank_(acc, payouts, used) {
  if (!payouts.length) return;
  const range = "TxnDate >= '" + kashierShiftDate_(payouts[0].date, -3) + "' and TxnDate <= '" + kashierShiftDate_(payouts[payouts.length - 1].date, 10) + "'", rows = [];
  const ref = function (x) { return x ? String(x.value) : ''; };
  const add = function (id, date, a, own, bank) { if (own || bank) rows.push({ id: id, date: date, a: Number(a), own: own }); };
  qboAll_('Deposit', range).forEach(function (d) {   // إيداع قد يجمع عدة مبالغ: سطر نون وحده يكفي
    const mine = (d.Line || []).filter(function (l) { return l.DepositLineDetail && ref(l.DepositLineDetail.AccountRef) === acc.noon; });
    mine.forEach(function (l) { add(d.Id, d.TxnDate, l.Amount === undefined ? d.TotalAmt : l.Amount, true, true); });
    if (!mine.length) add(d.Id, d.TxnDate, d.TotalAmt, false, ref(d.DepositToAccountRef) === acc.bank);
  });
  qboAll_('Transfer', range).forEach(function (x) { add(x.Id, x.TxnDate, x.Amount, ref(x.FromAccountRef) === acc.noon, ref(x.ToAccountRef) === acc.bank); });
  qboAll_('JournalEntry', range).forEach(function (j) {
    if (String(j.PrivateNote || '').indexOf('PetFriend Noon') === 0) return;   // قيود هذا الملف
    const L = (j.Line || []).filter(function (l) { return l.JournalEntryLineDetail; });
    const at = function (type, a) { return L.filter(function (l) { return l.JournalEntryLineDetail.PostingType === type && ref(l.JournalEntryLineDetail.AccountRef) === a; }); };
    const mine = at('Credit', acc.noon);
    mine.forEach(function (l) { add(j.Id, j.TxnDate, l.Amount, true, true); });
    if (!mine.length) at('Debit', acc.bank).forEach(function (l) { add(j.Id, j.TxnDate, l.Amount, false, true); });
  });
  payouts.forEach(function (p) {
    const hit = rows.filter(function (r) {
      return !used[r.id] && Math.abs(r.a - p.amount) < 0.005 && r.date >= kashierShiftDate_(p.date, -3) && r.date <= kashierShiftDate_(p.date, 10);
    }).sort(function (a, b) { return b.own - a.own; })[0];
    if (!hit) { p.status = 'wait'; return; }
    used[hit.id] = 1;
    p.status = hit.own ? 'found' : 'bank';
    p.q = hit.id;
  });
}

/* ---------- الخطة: تُحسب كاملة قبل أي ترحيل. قراءة فقط ---------- */
function noonPlan_(text) {
  const P = PropertiesService.getScriptProperties(), go = goLive_();
  const acc = { noon: req_(NOON.ACCOUNTS[0]), undep: req_(NOON.ACCOUNTS[1]), fees: req_(NOON.ACCOUNTS[2]), bank: req_(NOON.ACCOUNTS[3]) };
  acc.ads = String(P.getProperty('QBO_NOON_ADS_ACCOUNT_ID') || '').trim() || acc.fees;
  const file = text ? noonParse_(text) : { statements: [], payouts: [], problems: [] };
  const posted = jsonProp_(NOON.POSTED, {}), held = jsonProp_(NOON.HELD, []), returned = jsonProp_(NOON.RETURNS, {});
  const problems = file.problems.slice(), late = [];   // late: طلبات تُنقل بقيد مستقل إذا طابقت

  const asc = function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; };
  const byId = {};
  file.statements.forEach(function (s) {
    const old = posted[s.id];
    byId[s.id] = s;
    s.old = beforeGoLive_(s.date);
    s.status = old && Math.abs(old[1] - s.net) > 0.01 ? 'changed' : old ? 'posted' : s.old ? 'old' : s.bad ? 'bad' : 'wait';
    if (old) s.q = old[0];
  });

  // أي كشوف تغطيها كل حوالة لم تُرحَّل بعد
  const openSt = file.statements.filter(function (s) { return !posted[s.id]; }), openPay = file.payouts.filter(function (p) { return !posted[p.key]; });
  const opening = go && file.statements.some(function (s) { return s.old; }) && todayCairo_() < kashierShiftDate_(go, 60);
  const oldOwed = opening ? noonChain_(file.statements.filter(function (s) { return s.old; }), file.payouts.filter(function (p) { return p.date < go; })) : null;
  const owed = noonChain_(openSt, openPay);
  const covered = {};
  let last = '';
  const mine = openPay.filter(function (p) {   // الحوالات التي ستُرحَّل
    if (p.covers) p.covers.forEach(function (id) { covered[id] = 1; if (byId[id].date > last) last = byId[id].date; });
    if (beforeGoLive_(p.date)) return false;
    if (!p.covers) { problems.push('حوالة نون بتاريخ ' + p.date + ' بمبلغ ' + p.amount + ' لا تطابق كشوف هذا الملف، فلم تُرحَّل. ارفع ملفًا بفترة أطول تظهر فيه كشوفها.'); return false; }
    p.all = p.covers.map(function (id) { return byId[id]; });
    p.st = p.all.filter(function (s) { return !s.old; });
    p.oldNet = payR2_(p.all.reduce(function (x, s) { return x + (s.old ? s.net : 0); }, 0));
    return !p.st.some(function (s) { return s.bad; });
  });
  file.statements.forEach(function (s) {
    if (s.status === 'changed') problems.push('الكشف ' + s.id + ' مُرحَّل من قبل (قيد ' + s.q + ') بصافٍ غير الموجود في هذا الملف. لم يُغيَّر شيء، راجع القيد في QuickBooks.');
    if (s.status === 'bad') problems.push('الكشف ' + s.id + ' ' + s.bad + '، ولن تُرحَّل حوالته.');
    if (s.status === 'wait' && !covered[s.id] && s.date < last) problems.push('الكشف ' + s.id + ' لم تغطه أي حوالة، مع أن كشفًا بعده دُفع. راجعه في حساب نون.');
  });

  // قيد موجود في QBO والعلامة ضائعة: نقرأ من سطوره الطلبات التي نقلها
  mine.forEach(function (p) {
    p.post = 'new';
    p.doc = noonPayoutJe_(acc, p, p.st, [], p.oldNet).DocNumber;
    const je = p.st.length ? qboFindByDoc_('journalentry', p.doc)[0] : null;
    p.st.forEach(function (s) { s.status = 'new'; });
    if (!je) return;
    p.post = 'found'; p.je0 = je.Id; p.inQbo = {};
    (je.Line || []).forEach(function (l) { const m = String(l.Description || '').match(/^(بيع|مرتجع) نون (\S+).* \| (\S+)$/); if (m) p.inQbo[m[2] + '|' + m[3] + '|' + (m[1] === 'بيع' ? 'S' : 'R')] = 1; });
    let out = 0;
    p.st.forEach(function (s) { s.status = 'found'; s.q = je.Id; s.orders.forEach(function (r) { if (!p.inQbo[r.id]) out += r.a; }); });
    if (Math.abs(noonDelta_(acc, je.Line || []) - payR2_(p.amount - p.oldNet - out)) <= 0.01) return;
    p.post = 'changed';
    p.st.forEach(function (s) { s.status = 'changed'; });
    problems.push('القيد ' + p.doc + ' موجود في QuickBooks (رقم ' + je.Id + ') بمبالغ غير الموجودة في هذا الملف. لم يُغيَّر شيء، راجع القيد.');
  });
  const pay = mine.filter(function (p) { return p.post !== 'changed'; }), fresh = {};   // fresh: كشوف تدخل قيد حوالة جديدًا الآن
  pay.forEach(function (p) { if (p.post === 'new') p.st.forEach(function (s) { fresh[s.id] = 1; }); });

  let rows = held.map(function (h) { return Object.assign({}, h, { held: true }); });
  pay.forEach(function (p) { p.st.forEach(function (s) {
    rows = rows.concat(s.orders.filter(function (r) { return !(p.inQbo && p.inQbo[r.id]) && !rows.some(function (x) { return x.id === r.id; }); }));
  }); });

  // طلبات شوبيفاي: من أقدم طلب مطلوب. وقرب تاريخ البدء نقرأ ما قبله أيضًا لحساب الرصيد الافتتاحي
  const days = rows.map(function (r) { return r.d; }).filter(function (d) { return /^\d{4}-\d{2}-\d{2}$/.test(d); }).concat(opening ? [kashierShiftDate_(go, -45)] : [], text ? [] : [kashierShiftDate_(todayCairo_(), -30)]).sort();
  const shop = rows.length || opening || !text ? noonShopify_(kashierShiftDate_(days[0] || kashierShiftDate_(todayCairo_(), -60), -3)) : { by: {}, all: [] };
  noonMatch_(rows, shop, returned);

  const by = {};
  rows.forEach(function (r) { by[r.id] = r; });
  pay.forEach(function (p) {
    if (p.post !== 'new') return;
    p.rows = p.st.reduce(function (l, s) { return l.concat(s.orders.filter(function (r) { return by[r.id] === r; })); }, []);
    p.je = noonPayoutJe_(acc, p, p.st, p.rows.filter(function (r) { return r.do === 'move'; }), p.oldNet);
  });
  rows.forEach(function (r) { if (r.do === 'move' && (r.held || !fresh[r.s])) { r.je = noonLateJe_(acc, r); late.push(r); } });

  // متابعة البنك: حوالات الملف، وما رُحّل من قبل ولم تظهر حركته البنكية بعد
  const used = {}, inFile = {};
  file.payouts.forEach(function (p) { inFile[p.key] = 1; });
  Object.keys(posted).forEach(function (k) { if (k.indexOf('P|') === 0) used[posted[k][0]] = 1; });
  const pays = file.payouts.concat(Object.keys(posted).filter(function (k) { return k.indexOf('P|') === 0 && posted[k][0] === '-' && !inFile[k]; })
    .map(function (k) { return { key: k, amount: posted[k][1], date: posted[k][2] }; })).sort(asc);
  pays.forEach(function (p) {
    const old = posted[p.key];
    if (old) { p.post = 'posted'; p.je0 = old[3]; p.n0 = old[4]; }
    p.post = p.post || (beforeGoLive_(p.date) ? 'old' : 'stop');
    p.status = beforeGoLive_(p.date) ? 'old' : old && old[0] !== '-' ? 'found' : '';
    if (p.status === 'found') p.q = old[0];
  });
  noonBank_(acc, pays.filter(function (p) { return !p.status; }), used);
  pays.forEach(function (p) {
    p.mark = p.post === 'posted' && p.status === 'found' && posted[p.key][0] === '-';   // ظهرت حركته البنكية: تُحفظ
    if (p.status === 'bank') problems.push('حوالة نون بتاريخ ' + p.date + ' بمبلغ ' + p.amount + ': في QuickBooks حركة بنكية بالمبلغ نفسه (رقم ' + p.q + ') على حساب آخر. إذا كانت هي حوالة نون، فاجعل الحساب المقابل فيها حساب نون.');
  });
  const done = function (p) { return p.post === 'posted' || p.post === 'new' || p.post === 'found'; };
  const unpaid = pays.filter(function (p) { return done(p) && (p.status === 'wait' || p.status === 'bank'); }).reduce(function (x, p) { return payR2_(x + p.amount); }, 0);
  const oldLeft = openSt.filter(function (s) { return s.old && !covered[s.id]; }).reduce(function (x, s) { return payR2_(x + s.net); }, 0);   // من الرصيد الافتتاحي ولم تصل حوالته

  const hold = rows.filter(function (r) { return r.do === 'hold'; });
  const jes = pay.filter(function (p) { return p.je; }).map(function (p) { return p.je; }).concat(late.map(function (r) { return r.je; }));
  const plan = { acc: acc, dry: dryRun_(NOON.DRY), goLive: go, statements: file.statements, payouts: pays, pay: pay, unpaid: unpaid, oldLeft: oldLeft, rows: rows, late: late, held: hold, problems: problems,
    todo: jes.filter(function (j) { return j.Line.length; }).length, marks: pay.length + pays.filter(function (p) { return p.mark; }).length,
    openSales: payR2_(rows.reduce(function (s, r) { return s + (r.do === 'open' ? r.a : 0); }, 0)),
    owed: owed, heldSum: payR2_(hold.reduce(function (s, r) { return s + r.a; }, 0)), move: payR2_(jes.reduce(function (s, j) { return s + noonDelta_(acc, j.Line); }, 0)) };
  if (opening && oldOwed !== null) {
    const onOld = {};
    file.statements.forEach(function (s) { if (s.old) s.orders.forEach(function (r) { onOld[r.o] = 1; }); });
    const wait = shop.all.filter(function (o) { return o.day < go && o.st === 'PAID' && !onOld[o.nr]; });
    plan.opening = { owed: oldOwed, orders: wait.length, sales: payR2_(wait.reduce(function (s, o) { return s + o.total; }, 0)) };
  }
  const a = qboAll_('Account', "Id = '" + acc.noon.replace(/[^0-9]/g, '') + "'")[0];
  if (!a) throw new Error('حساب نون رقم ' + acc.noon + ' غير موجود في شركة QuickBooks المرتبطة.');
  plan.bal = payR2_(a.CurrentBalance || 0);
  plan.key = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify([jes, hold.map(function (r) { return [r.id, r.a]; }), file.statements.map(function (s) { return [s.id, s.status]; }), pays.map(function (p) { return [p.key, p.status, p.post]; })]), Utilities.Charset.UTF_8));
  return plan;
}

// ما يصل إلى الواجهة: دون القيود نفسها
function noonView_(p) {
  const has = {};
  p.rows.forEach(function (r) { if (r.held) return; has[r.s] = has[r.s] || { move: 0, open: 0, hold: 0 }; has[r.s][r.do]++; });
  const sales = function (s, k) { return payR2_(s.orders.reduce(function (x, r) { return x + ((r.a > 0) === k ? r.a : 0); }, 0)); };
  const after = payR2_(p.bal + p.move), want = payR2_(p.unpaid + p.oldLeft - p.heldSum);
  return { key: p.key, dry: p.dry, goLive: p.goLive, todo: p.todo, marks: p.marks, problems: p.problems, opening: p.opening || null, openSales: p.openSales,
    owed: p.owed, heldSum: p.heldSum, unpaid: p.unpaid, bal: p.bal, after: after, oldLeft: p.oldLeft, diff: payR2_(after - want),
    statements: p.statements.map(function (s) {
      return { id: s.id, date: s.date, status: s.status, q: s.q || '', net: s.net, sales: sales(s, true), returns: sales(s, false), comm: s.comm, ship: s.ship, ads: s.ads, other: s.other, orders: s.orders.length, n: has[s.id] || null };
    }).reverse(),
    payouts: p.payouts.map(function (x) {
      const add = function (f) { return payR2_((x.st || []).reduce(function (y, s) { return y + f(s); }, 0)); }, of = function (w) { return payR2_((x.rows || []).reduce(function (y, r) { return y + (r.do === w ? r.a : 0); }, 0)); };
      return { date: x.date, amount: x.amount, status: x.status, post: x.je && !x.je.Line.length ? 'old' : x.post, q: x.q || '', je: x.je0 || '', covers: x.covers ? x.covers.length : x.n0 || 0,
        sum: x.je && x.je.Line.length ? { doc: x.je.DocNumber, orders: x.rows.filter(function (r) { return r.do === 'move'; }).length, move: of('move'), comm: add(function (s) { return s.comm; }), ship: add(function (s) { return s.ship; }), other: add(function (s) { return s.other; }), ads: add(function (s) { return s.ads; }),
          diff: payR2_(x.amount - x.oldNet - add(function (s) { return s.net; })), net: noonDelta_(p.acc, x.je.Line) } : null };
    }).reverse(),
    late: p.late.map(noonHeld_), held: p.held.map(noonHeld_) };
}
function noonHeld_(r) { return { id: r.id, o: r.o, s: r.s, k: r.k, a: r.a, d: r.d, w: r.w, n: r.n, sa: r.sa }; }

function noonLog_(p) {
  p.statements.forEach(function (s) { out_('', s.id + ' | ' + s.date + ' | صافي ' + s.net + ' | ' + s.status); });
  p.payouts.forEach(function (x) { out_('', 'حوالة ' + x.date + ' | ' + x.amount + ' | القيد: ' + x.post + ' | البنك: ' + x.status + (x.covers ? ' | كشوف: ' + x.covers.length : '')); });
  p.held.forEach(function (r) { out_('WARN', r.o + ' (' + r.a + '): ' + NOON_WHY[r.w] + (r.sa !== null && r.sa !== undefined ? ' (شوبيفاي ' + r.sa + ')' : '')); });
  p.problems.forEach(function (x) { out_('WARN', x); });
  if (p.owed !== null) out_('', 'كشوف تنتظر حوالتها: ' + p.owed + ' | رصيد نون في QuickBooks: ' + p.bal);
}

/* ---------- ما يعمل من الكارت: فحص الإعدادات والطلبات المعلقة، دون ملف ودون كتابة ---------- */
function noonCheck() {
  const p = withDry_(function () { return noonPlan_(''); });
  noonLog_(p);
  return { noonCheck: true, held: p.held.length, ready: p.late.length, balance: p.bal };
}
function noonPreview() { return noonCheck(); }

/* ---------- صفحة نون في الواجهة ---------- */
function api_noonBox(t) {
  auth_(t);
  const all = PropertiesService.getScriptProperties().getProperties(), posted = jsonProp_(NOON.POSTED, {});
  const out = { dry: dryRun_(NOON.DRY), goLive: all.GO_LIVE_DATE || '', missing: NOON.ACCOUNTS.filter(function (k) { return !all[k]; }), held: jsonProp_(NOON.HELD, []),
    hist: Object.keys(posted).filter(function (k) { return k.indexOf('P|') === 0; }).map(function (k) { return { bank: posted[k][0], a: posted[k][1], date: posted[k][2], q: posted[k][3], n: posted[k][4] }; })
      .sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; }).slice(0, 30) };
  if (!out.missing.length) try {
    const a = qboAll_('Account', "Id = '" + all[NOON.ACCOUNTS[0]].replace(/[^0-9]/g, '') + "'")[0];
    if (!a) throw new Error('حساب نون غير موجود في شركة QuickBooks المرتبطة.');
    out.balance = payR2_(a.CurrentBalance || 0);
  } catch (e) { out.balanceError = e.message; }
  return out;
}

// text فارغ = أعد مطابقة الطلبات المعلقة فقط
function api_noonPreview(t, text) {
  auth_(t);
  let view = null;
  const r = runLogged_('noon', 'manual', 'noonPreview', function () {
    const p = noonPlan_(text);
    noonLog_(p);
    view = noonView_(p);
    return { noon: true, dryRun: true, ready: p.todo, held: p.held.length };
  });
  if (!view) throw new Error(r.error || r.summary);
  return view;
}

// key: بصمة المعاينة التي رآها المستخدم. إذا تغيّر أي شيء بعدها (شوبيفاي أو QBO أو تشغيل آخر) فلا يُرحَّل شيء
function api_noonPost(t, text, key) {
  auth_(t);
  const r = runLogged_('noon', 'manual', 'noonPost', function () { return noonPost_(text, key); });
  return { status: r.status, error: r.error, summary: r.summary, log: r.log, box: api_noonBox(t) };
}

function noonPost_(text, key) {
  const started = Date.now(), P = PropertiesService.getScriptProperties(), p = noonPlan_(text);
  if (p.key !== key) throw new Error('لم يُرحَّل شيء: تغيّرت البيانات بعد المعاينة. ارفع الملف مرة أخرى وراجع المعاينة الجديدة.');
  if (p.dry) {
    p.pay.concat(p.late).forEach(function (x) { if (x.je) out_('', 'DRY ' + JSON.stringify(x.je)); });
    return { noon: true, dryRun: true, ready: p.todo, held: p.held.length };
  }
  needGoLive_(false);
  const posted = jsonProp_(NOON.POSTED, {}), returned = jsonProp_(NOON.RETURNS, {});
  let held = jsonProp_(NOON.HELD, []);
  if (propBytes_(JSON.stringify(p.held.map(noonHeld_))) > PROP_MAX_BYTES) throw new Error('لم يُرحَّل شيء: الطلبات المعلقة كثيرة جدًا (' + p.held.length + '). صحّح بعضها في شوبيفاي أولًا.');
  // العلامات تُحفظ بعد كل قيد مباشرة، فالتوقف في المنتصف لا يكرر ولا يُسقط شيئًا
  const save = function () {
    const o = {};
    o[NOON.POSTED] = fitJson_(posted); o[NOON.RETURNS] = fitJson_(returned); o[NOON.HELD] = JSON.stringify(held);
    P.setProperties(o, false);
  };
  const moved = function (r) { if (r.k === 'R') returned[r.o] = payR2_((returned[r.o] || 0) - r.a); };
  const res = { noon: true, payouts: 0, moved: 0, late: 0, held: 0, left: 0 };
  const steps = [];
  p.pay.forEach(function (x) {
    steps.push(function () {
      const q = x.post === 'found' ? x.je0 : x.je.Line.length ? qboPost_('journalentry', x.je).JournalEntry.Id : '-';   // '-' حوالة كل كشوفها من الرصيد الافتتاحي
      const mine = p.rows.filter(function (r) { return !r.held && x.st.some(function (s) { return s.id === r.s; }); });
      if (x.post === 'new') mine.forEach(function (r) { if (r.do === 'move') { moved(r); res.moved++; } });
      if (x.inQbo) x.st.forEach(function (s) { s.orders.forEach(function (r) { if (x.inQbo[r.id]) moved(r); }); });
      x.all.forEach(function (s) { posted[s.id] = [String(q), s.net, s.date]; });
      posted[x.key] = [x.status === 'found' ? String(x.q) : '-', x.amount, x.date, String(q), x.all.length];
      // طلب مطابق في قيد وُجد في QBO يُنقل بقيد مستقل: يبقى معلقًا حتى يُرحَّل قيده
      held = held.concat(mine.filter(function (r) { return r.do === 'hold' || (x.post === 'found' && r.do === 'move'); }).map(noonHeld_));
      res.payouts++;
    });
  });
  p.late.forEach(function (r) {
    steps.push(function () { qboPost_('journalentry', r.je); moved(r); held = held.filter(function (h) { return h.id !== r.id; }); res.late++; });
  });
  p.payouts.forEach(function (x) { if (x.mark) posted[x.key][0] = String(x.q); });   // متابعة فقط، دون قيد

  // سبب التعليق المعروض يتحدّث، وما أصبح من الرصيد الافتتاحي يخرج من القائمة
  held = held.filter(function (h) { return !p.rows.some(function (r) { return r.held && r.id === h.id && r.do === 'open'; }); })
    .map(function (h) { return noonHeld_(p.rows.filter(function (r) { return r.id === h.id; })[0] || h); });
  save();
  for (let i = 0; i < steps.length; i++) {
    if (Date.now() - started > NOON.MAX_MS) { res.left = steps.length - i; break; }
    try { steps[i](); } catch (e) {
      throw new Error('توقف الترحيل بعد ' + i + ' من ' + steps.length + '. ما رُحّل محفوظ، ورفع الملف مرة أخرى يكمل الباقي دون تكرار. السبب: ' + ((e && e.message) || e));
    }
    save();
  }
  noonLog_(p);
  if (res.left) out_('WARN', 'اقترب حد الوقت، والمتبقي ' + res.left + '. ارفع الملف مرة أخرى ليكتمل.');
  res.held = held.length;
  return res;
}

// المستخدم سجّل الطلب بنفسه في QuickBooks: يخرج من القائمة. لا يكتب شيئًا في QBO
function api_noonSettle(t, id) {
  auth_(t);
  const r = runLogged_('noon', 'manual', 'noonSettle', function () {
    const held = jsonProp_(NOON.HELD, []), left = held.filter(function (h) { return h.id !== String(id); });
    if (left.length === held.length) throw new Error('هذا الطلب لم يعد في القائمة. حدّث الصفحة.');
    PropertiesService.getScriptProperties().setProperty(NOON.HELD, JSON.stringify(left));
    out_('', 'سوّاه المستخدم بنفسه: ' + id);
    return { ok: true };
  });
  if (r.status === 'error' || !r.result) throw new Error(r.error || r.summary);
  return api_noonBox(t);
}
