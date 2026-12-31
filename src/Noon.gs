/*********************************************************
 * Noon.gs — كشف معاملات نون (ملف CSV يرفعه المستخدم) ← قيود QBO
 *
 * الإيراد يأتي من شوبيفاي وحده (رابط QuickBooks يضعه في الأموال غير المودعة). هذا الملف لا يسجل إيرادًا ولا يحرّك مخزونًا.
 *
 * قيد لكل كشف (رقم المستند = رقم الكشف):
 *   بيع مطابق في شوبيفاي:   مدين نون / دائن الأموال غير المودعة     والمرتجع بالعكس
 *   العمولة والشحن وغيرهما: مدين مصروف الرسوم / دائن نون
 *   الإعلانات:              مدين مصروف الإعلانات / دائن نون
 * التحويل البنكي لا يُرحَّل من هنا: يُسجَّل من كشف البنك (مدين البنك / دائن نون). نقرؤه من الملف لنعرف الكشوف المدفوعة، ونبحث عن حركته في QBO.
 *
 * الطلب غير المطابق لا يوقف الكشف: تُرحَّل الرسوم، ويبقى الطلب في NOON_HELD حتى يُصحَّح في شوبيفاي (قيد مستقل لاحقًا)
 * أو يقول المستخدم إنه سوّاه بنفسه. فرصيد نون في QBO = ما على نون - الطلبات المعلقة.
 *
 * البدء: لا يُرحَّل كشف قبل GO_LIVE_DATE. وطلب أُنشئ في شوبيفاي قبله يخص الرصيد الافتتاحي لنون: تُسجَّل رسومه ولا يُنقل بيعه.
 *
 * منع التكرار: NOON_POSTED للكشوف، ثم رقم المستند في QBO. والتحويلات محفوظة فيه للمتابعة فقط: رقم حركتها في QBO، أو '-' إذا لم تُسجَّل بعد.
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
  return noonLines_(acc, acc.undep, acc.noon, r.a, (r.k === 'S' ? 'بيع' : 'مرتجع') + ' نون ' + r.o + (r.n ? ' (' + r.n + ')' : '') + ' | ' + r.s);
}
function noonDelta_(acc, lines) {   // أثر السطور على حساب نون
  return payR2_(lines.reduce(function (s, l) {
    const x = l.JournalEntryLineDetail;
    return s + (x && x.AccountRef.value === acc.noon ? (x.PostingType === 'Debit' ? 1 : -1) * Number(l.Amount) : 0);
  }, 0));
}
function noonStatementJe_(acc, s, moves) {
  let L = [];
  moves.forEach(function (r) { L = L.concat(noonMoveLines_(acc, r)); });
  const fee = function (to, amount, what) { L = L.concat(noonLines_(acc, acc.noon, to, -amount, what + ' | ' + s.id)); };
  fee(acc.fees, s.comm, 'عمولة نون');
  fee(acc.fees, s.ship, 'شحن وتجهيز نون بعد خصم ما حُصّل من العميل');
  fee(acc.fees, s.other, 'رسوم نون الأخرى');
  fee(acc.ads, s.ads, 'إعلانات نون بعد خصم الدعم');
  return { DocNumber: s.id.slice(-21), TxnDate: s.date, PrivateNote: 'PetFriend Noon statement ' + s.id, Line: L };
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

  file.statements.forEach(function (s) {
    const old = posted[s.id];
    s.status = beforeGoLive_(s.date) ? 'old' : old ? (Math.abs(old[1] - s.net) > 0.01 ? 'changed' : 'posted') : s.bad ? 'bad' : 'new';
    if (old) s.q = old[0];
    if (s.status !== 'new') return;
    const je = qboFindByDoc_('journalentry', s.id.slice(-21))[0];   // ضاعت العلامة أو انقطع الرد بعد الترحيل
    if (!je) return;
    s.q = je.Id; s.status = 'found'; s.inQbo = {};
    (je.Line || []).forEach(function (l) { const m = String(l.Description || '').match(/^(بيع|مرتجع) نون (\S+)/); if (m) s.inQbo[m[2] + '|' + s.id + '|' + (m[1] === 'بيع' ? 'S' : 'R')] = 1; });
    const out = s.orders.filter(function (r) { return !s.inQbo[r.id]; }).reduce(function (x, r) { return x + r.a; }, 0);
    if (Math.abs(noonDelta_(acc, je.Line || []) - payR2_(s.net - out)) > 0.01) s.status = 'changed';
  });
  file.statements.forEach(function (s) {
    if (s.status === 'changed') problems.push('الكشف ' + s.id + ' مُرحَّل من قبل (قيد ' + s.q + ') بمبالغ غير الموجودة في هذا الملف. لم يُغيَّر شيء، راجع القيد في QuickBooks.');
    if (s.status === 'bad') problems.push('الكشف ' + s.id + ' ' + s.bad + '، ولن يُرحَّل.');
  });

  const fresh = file.statements.filter(function (s) { return s.status === 'new'; });
  let rows = held.map(function (h) { return Object.assign({}, h, { held: true }); });
  file.statements.forEach(function (s) {
    if (s.status === 'new' || s.status === 'found') rows = rows.concat(s.orders.filter(function (r) { return !(s.inQbo && s.inQbo[r.id]) && !rows.some(function (x) { return x.id === r.id; }); }));
  });

  // طلبات شوبيفاي: من أقدم طلب مطلوب. وقرب تاريخ البدء نقرأ ما قبله أيضًا لحساب الرصيد الافتتاحي
  const opening = go && file.statements.some(function (s) { return s.status === 'old'; }) && todayCairo_() < kashierShiftDate_(go, 60);
  const days = rows.map(function (r) { return r.d; }).filter(function (d) { return /^\d{4}-\d{2}-\d{2}$/.test(d); }).concat(opening ? [kashierShiftDate_(go, -45)] : [], text ? [] : [kashierShiftDate_(todayCairo_(), -30)]).sort();
  const shop = rows.length || opening || !text ? noonShopify_(kashierShiftDate_(days[0] || kashierShiftDate_(todayCairo_(), -60), -3)) : { by: {}, all: [] };
  noonMatch_(rows, shop, returned);

  const by = {};
  rows.forEach(function (r) { by[r.id] = r; });
  fresh.forEach(function (s) { s.je = noonStatementJe_(acc, s, s.orders.filter(function (r) { return by[r.id] === r && r.do === 'move'; })); });
  rows.forEach(function (r) { if (r.do === 'move' && !fresh.some(function (s) { return s.id === r.s && !r.held; })) { r.je = noonLateJe_(acc, r); late.push(r); } });

  // التحويلات: مطابقة بكل الكشوف المعروفة (الملف + ما رُحّل من قبل)
  const inFile = {};
  file.statements.concat(file.payouts).forEach(function (x) { inFile[x.id || x.key] = 1; });
  const known = { s: file.statements.slice(), p: file.payouts.slice() }, used = {};
  Object.keys(posted).forEach(function (k) {
    used[posted[k][0]] = 1;
    if (inFile[k]) return;
    if (k.indexOf('P|') === 0) known.p.push({ key: k, date: posted[k][2], amount: posted[k][1] });
    else known.s.push({ id: k, date: posted[k][2], net: posted[k][1] });
  });
  const asc = function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; };
  known.s.sort(asc); known.p.sort(asc);
  const oldOnly = function (l) { return l.filter(function (x) { return go && x.date < go; }); };
  const oldOwed = opening ? noonChain_(oldOnly(known.s), oldOnly(known.p)) : null;
  const owed = noonChain_(known.s, known.p);

  // تحويلات الملف، وما حُفظ من قبل ولم تظهر حركته في QBO بعد
  const pays = known.p.filter(function (p) { return inFile[p.key] || posted[p.key][0] === '-'; });
  pays.forEach(function (p) {
    const old = posted[p.key];
    p.status = beforeGoLive_(p.date) ? 'old' : old && old[0] !== '-' ? 'found' : '';
    if (p.status === 'found') p.q = old[0];
  });
  noonBank_(acc, pays.filter(function (p) { return !p.status; }), used);
  pays.forEach(function (p) {
    const old = posted[p.key], q = p.status === 'found' ? String(p.q) : '-';
    p.mark = p.status !== 'old' && (!old || old[0] !== q);   // يُحفظ مع الترحيل
    if (p.status === 'bank') problems.push('تحويل نون بتاريخ ' + p.date + ' بمبلغ ' + p.amount + ': في QuickBooks حركة بنكية بالمبلغ نفسه (رقم ' + p.q + ') على حساب آخر. إذا كانت هي تحويل نون، فاجعل الحساب المقابل فيها حساب نون.');
    if (!old && p.status !== 'old' && !p.covers) problems.push('تحويل نون بتاريخ ' + p.date + ' بمبلغ ' + p.amount + ' لا يطابق كشوفًا في هذا الملف. ارفع ملفًا بفترة أطول للتأكد من أنه لا ينقص كشف.');
  });
  const unpaid = pays.filter(function (p) { return p.status === 'wait' || p.status === 'bank'; }).reduce(function (x, p) { return payR2_(x + p.amount); }, 0);   // خرج من نون، ولم يُسجَّل في QBO بعد

  const hold = rows.filter(function (r) { return r.do === 'hold'; });
  const jes = fresh.map(function (s) { return s.je; }).concat(late.map(function (r) { return r.je; }));
  const found = file.statements.filter(function (x) { return x.status === 'found'; }).length + pays.filter(function (p) { return p.mark; }).length;
  const plan = { acc: acc, dry: dryRun_(NOON.DRY), goLive: go, statements: file.statements, payouts: pays, unpaid: unpaid, rows: rows, late: late, held: hold, problems: problems, found: found,
    todo: jes.filter(function (j) { return j.Line.length; }).length, marks: fresh.length + found,
    openSales: payR2_(rows.reduce(function (s, r) { return s + (r.do === 'open' ? r.a : 0); }, 0)),
    owed: owed, heldSum: payR2_(hold.reduce(function (s, r) { return s + r.a; }, 0)), move: payR2_(jes.reduce(function (s, j) { return s + noonDelta_(acc, j.Line); }, 0)) };
  if (opening && oldOwed !== null) {
    const onOld = {};
    file.statements.forEach(function (s) { if (s.status === 'old') s.orders.forEach(function (r) { onOld[r.o] = 1; }); });
    const wait = shop.all.filter(function (o) { return o.day < go && o.st === 'PAID' && !onOld[o.nr]; });
    plan.opening = { owed: oldOwed, orders: wait.length, sales: payR2_(wait.reduce(function (s, o) { return s + o.total; }, 0)) };
  }
  const a = qboAll_('Account', "Id = '" + acc.noon.replace(/[^0-9]/g, '') + "'")[0];
  if (!a) throw new Error('حساب نون رقم ' + acc.noon + ' غير موجود في شركة QuickBooks المرتبطة.');
  plan.bal = payR2_(a.CurrentBalance || 0);
  plan.key = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify([jes, hold.map(function (r) { return [r.id, r.a]; }), file.statements.map(function (s) { return [s.id, s.status]; }), pays.map(function (p) { return [p.key, p.status]; })]), Utilities.Charset.UTF_8));
  return plan;
}

// ما يصل إلى الواجهة: دون القيود نفسها
function noonView_(p) {
  const has = {};
  p.rows.forEach(function (r) { has[r.s] = has[r.s] || { move: 0, open: 0, hold: 0 }; has[r.s][r.do]++; });
  const sales = function (s, k) { return payR2_(s.orders.reduce(function (x, r) { return x + ((r.a > 0) === k ? r.a : 0); }, 0)); };
  const after = payR2_(p.bal + p.move), want = p.owed === null ? null : payR2_(p.owed - p.heldSum + p.unpaid);
  return { key: p.key, dry: p.dry, goLive: p.goLive, todo: p.todo, marks: p.marks, problems: p.problems, opening: p.opening || null, openSales: p.openSales,
    owed: p.owed, heldSum: p.heldSum, unpaid: p.unpaid, bal: p.bal, after: after, diff: want === null ? null : payR2_(after - want),
    statements: p.statements.map(function (s) {
      return { id: s.id, date: s.date, status: s.status, q: s.q || '', net: s.net, sales: sales(s, true), returns: sales(s, false), comm: s.comm, ship: s.ship, ads: s.ads, other: s.other, orders: s.orders.length, n: has[s.id] || null };
    }).reverse(),
    payouts: p.payouts.map(function (x) { return { date: x.date, amount: x.amount, status: x.status, q: x.q || '', covers: x.covers ? x.covers.length : 0 }; }).reverse(),
    late: p.late.map(noonHeld_), held: p.held.map(noonHeld_) };
}
function noonHeld_(r) { return { id: r.id, o: r.o, s: r.s, k: r.k, a: r.a, d: r.d, w: r.w, n: r.n, sa: r.sa }; }

function noonLog_(p) {
  p.statements.forEach(function (s) { out_('', s.id + ' | ' + s.date + ' | صافي ' + s.net + ' | ' + s.status); });
  p.payouts.forEach(function (x) { out_('', 'تحويل ' + x.date + ' | ' + x.amount + ' | ' + x.status + (x.covers ? ' | كشوف: ' + x.covers.length : '')); });
  p.held.forEach(function (r) { out_('WARN', r.o + ' (' + r.a + '): ' + NOON_WHY[r.w] + (r.sa !== null && r.sa !== undefined ? ' (شوبيفاي ' + r.sa + ')' : '')); });
  p.problems.forEach(function (x) { out_('WARN', x); });
  if (p.owed !== null) out_('', 'المستحق على نون حسب الكشوف: ' + p.owed + ' | رصيد نون في QuickBooks: ' + p.bal);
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
    hist: Object.keys(posted).map(function (k) { return { pay: k.indexOf('P|') === 0, id: k, q: posted[k][0], a: posted[k][1], date: posted[k][2] }; })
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
    p.statements.concat(p.late).forEach(function (x) { if (x.je) out_('', 'DRY ' + JSON.stringify(x.je)); });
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
  const res = { noon: true, statements: 0, payouts: 0, moved: 0, late: 0, held: 0, left: 0 };
  const steps = [];
  p.statements.forEach(function (s) {
    if (s.status !== 'new' && s.status !== 'found') return;
    steps.push(function () {
      const q = s.status === 'found' ? s.q : s.je.Line.length ? qboPost_('journalentry', s.je).JournalEntry.Id : '-';   // '-' كشف صافيه ومبالغه صفر
      const mine = p.rows.filter(function (r) { return r.s === s.id && !r.held; });
      if (s.status === 'new') mine.forEach(function (r) { if (r.do === 'move') { moved(r); res.moved++; } });
      if (s.inQbo) s.orders.forEach(function (r) { if (s.inQbo[r.id]) moved(r); });
      posted[s.id] = [String(q), s.net, s.date];
      // طلب مطابق في كشف وُجد في QBO يُنقل بقيد مستقل: يبقى معلقًا حتى يُرحَّل قيده
      held = held.concat(mine.filter(function (r) { return r.do === 'hold' || (s.status === 'found' && r.do === 'move'); }).map(noonHeld_));
      res.statements++;
    });
  });
  p.late.forEach(function (r) {
    steps.push(function () { qboPost_('journalentry', r.je); moved(r); held = held.filter(function (h) { return h.id !== r.id; }); res.late++; });
  });
  p.payouts.forEach(function (x) {
    if (x.mark) { posted[x.key] = [x.status === 'found' ? String(x.q) : '-', x.amount, x.date]; res.payouts++; }   // متابعة فقط، دون قيد
  });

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
