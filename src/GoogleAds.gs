function metaLine_(type, amt, acctId, desc) {
  return {
    DetailType: 'JournalEntryLineDetail', Amount: amt, Description: desc,
    JournalEntryLineDetail: {PostingType: type, AccountRef: {value: acctId}}
  };
}
function gadsSync50(dryRun) {
  const t0 = Date.now(), p = PropertiesService.getScriptProperties();
  needGoLive_(dryRun);
  const ss = SpreadsheetApp.openById(p.getProperty('SPREAD_SHEET_ID2'));
  const events = [];
  const byDay = gadsSpend_(ss);
  // مشكلة في ورقة الدفعات لا توقف المصروف
  let payError = '';
  try { gadsTx_(ss).forEach(function (e) { events.push(e); }); }
  catch (e) { payError = String((e && e.message) || e).substring(0, 120); out_('WARN', 'WARN: لم تُقرأ دفعات جوجل من ورقة GADS_TX: ' + payError); }
  // مصروف اليوم بيترحّل بعد ما اليوم يخلص بس (بتوقيت القاهرة)، عشان ما يترحّلش ناقص
  const today = Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyy-MM-dd');
  Object.keys(byDay).forEach(function (day) {
    if (day >= today) { Logger.log(day + ' | EXP | ' + byDay[day] + ' | WAIT: day not finished yet'); return; }
    events.push({kind: 'EXP', day: day, amt: Math.round(byDay[day] * 100) / 100, sign: 1, key: day, text: 'spend'});
  });

  events.sort(function (a, b) { return a.day < b.day ? 1 : a.day > b.day ? -1 : 0; });
  const amounts = JSON.parse(p.getProperty('GADS_DAY_AMOUNTS') || '{}'), changed = [];   // ما رُحّل لكل يوم، لمقارنته بأي تعديل من جوجل
  if (goLive_()) Logger.log('GO_LIVE_DATE ' + goLive_() + ': لا تُرحَّل الحركات التي قبله');

  const doneDays = JSON.parse(p.getProperty('GADS_DAYS_PROCESSED') || '[]');
  const doneTx = JSON.parse(p.getProperty('GADS_TX_PROCESSED') || '[]');
  const exp = p.getProperty('QBO_GADS_EXPENSE_ACCOUNT_ID'), clr = p.getProperty('QBO_GADS_CLEARING_ACCOUNT_ID'), pay = p.getProperty('QBO_META_PAYMENT_ACCOUNT_ID');
  const isDone_ = function (e) { return e.kind === 'EXP' ? doneDays.includes(e.key) : doneTx.includes(e.key) || doneTx.includes(e.old); };
  // أحدث 50 حركة، ومعها كل ما لم يُرحَّل في آخر 180 يومًا (تقرير الفوترة قد يُلصق متأخرًا)
  const since = Utilities.formatDate(new Date(Date.now() - 180 * 864e5), 'Africa/Cairo', 'yyyy-MM-dd');
  const list = events.filter(function (e) {
    return !beforeGoLive_(e.day) && (e.amt || amounts[e.day]);   // قبل GO_LIVE_DATE لا يُرحَّل شيء
  }).filter(function (e, i) { return i < 50 || (e.day >= since && !isDone_(e)); });
  let n = 0, ready = 0, total = 0;

  for (const e of list) {
    if (Date.now() - t0 > 270000) { Logger.log('Time limit, run again'); break; }
    const isDone = isDone_(e);
    Logger.log([e.day, e.kind, e.amt, isDone ? 'DONE' : 'NEW', e.text.slice(0, 50)].join(' | '));
    if (isDone && e.kind === 'EXP') spendChanged_('GADS-', 'جوجل', e.day, e.amt, amounts, changed);
    if (!e.amt || isDone) continue;
    if (dryRun) { ready++; total += e.amt; continue; }

    let dr, cr, doc;
    if (e.kind === 'EXP')      { dr = exp; cr = clr; doc = 'GADS-' + e.day; }
    else if (e.kind === 'PAY') { dr = clr; cr = pay; doc = 'GT-' + e.day.replace(/-/g, '') + '-' + (Math.abs(hash_(e.key)) % 100000); }
    else if (e.kind === 'FEE') { dr = e.sign > 0 ? exp : clr; cr = e.sign > 0 ? clr : exp; doc = 'GF-' + e.day.replace(/-/g, '') + '-' + (Math.abs(hash_(e.key)) % 100000); }
    else if (e.kind === 'REFUND') { dr = pay; cr = clr; doc = 'GR-' + e.day.replace(/-/g, '') + '-' + (Math.abs(hash_(e.key)) % 100000); }
    else {                       dr = e.sign > 0 ? clr : exp; cr = e.sign > 0 ? exp : clr; doc = 'GC-' + e.day.replace(/-/g, '') + '-' + (Math.abs(hash_(e.key)) % 100000); }
    const desc = 'Google Ads ' + e.kind + ' ' + e.day;
    const je = {DocNumber: doc, TxnDate: e.day, PrivateNote: desc,
                Line: [metaLine_('Debit', e.amt, dr, desc), metaLine_('Credit', e.amt, cr, desc)]};
    qboPost_('journalentry', je);   // بيتأكد الأول إن رقم المستند مش موجود في QBO
    if (e.kind === 'EXP') { doneDays.push(e.key); amounts[e.day] = e.amt; p.setProperty('GADS_DAY_AMOUNTS', fitJson_(amounts)); p.setProperty('GADS_DAYS_PROCESSED', fitJson_(doneDays.slice(-400))); }
    else { doneTx.push(e.key); p.setProperty('GADS_TX_PROCESSED', fitJson_(doneTx.slice(-400))); }
    n++; total += e.amt;
  }
  const out = dryRun ? { dryRun: true, ready: ready } : { gads: true, posted: n };
  out.total = Math.round(total * 100) / 100;
  if (changed.length) out.changed = changed;
  if (payError) out.payError = payError;
  if (!dryRun) p.setProperty('GADS_DAY_AMOUNTS', fitJson_(amounts));
  return out;
}
// مصروف كل يوم من ورقة GADS (التاريخ، المبلغ، العملة، دون صف عناوين). يملؤها سكريبت داخل حساب جوجل أدز (tools/google-ads-spend.js).
// اليوم المكرر لا يُجمع: يؤخذ آخر صف له.
function gadsSpend_(ss) {
  const sh = ss.getSheetByName('GADS');
  if (!sh) throw new Error('لا توجد ورقة باسم GADS في جدول إعلانات جوجل، وهي مصدر المصروف اليومي / No tab GADS');
  const raw = sh.getDataRange().getValues(), v = sh.getDataRange().getDisplayValues(), tz = ss.getSpreadsheetTimeZone() || 'Africa/Cairo';
  const byDay = {}, bad = [];
  v.forEach(function (r, i) {
    if (!String(r[0]).trim()) return;
    const day = gadsDay_(raw[i][0], r[0], tz), cell = raw[i][1];
    const amt = typeof cell === 'number' ? cell : String(cell).trim() === '' ? NaN : Number(String(cell).replace(/,/g, ''));
    if (!day || !(amt >= 0)) { if (i || day) bad.push(i + 1); return; }   // الصف الأول قد يكون عناوين
    if (beforeGoLive_(day)) return;
    const cur = String(r[2] || '').trim();
    if (cur && cur !== APP.CURRENCY) throw new Error('عملة حساب جوجل ' + cur + ' وليست ' + APP.CURRENCY + ': لم يُرحَّل شيء. / Google Ads currency is not ' + APP.CURRENCY);
    byDay[day] = amt;
  });
  if (bad.length) out_('WARN', 'WARN: صفوف غير مفهومة في ورقة GADS: ' + bad.slice(0, 10).join('، '));
  return byDay;
}
// الدفعات والأرصدة والرسوم من ورقة GADS_TX (تقرير الفوترة من جوجل، يُلصق يدويًا)
function gadsTx_(ss) {
  const sh = ss.getSheetByName('GADS_TX');
  if (!sh) throw new Error('No tab GADS_TX | tabs: ' + ss.getSheets().map(function (s) { return s.getName(); }).join(', '));
  const v = sh.getDataRange().getDisplayValues();
  const raw = sh.getDataRange().getValues();
  const sheetTz = ss.getSpreadsheetTimeZone() || 'Africa/Cairo';
  let badDates = 0;
  const H = v[0].map(function (h) { return String(h).trim().toLowerCase(); });
  const c = {date: H.indexOf('date'), type: H.indexOf('type'), desc: H.indexOf('description'),
             cost: H.indexOf('costs'), credit: H.indexOf('credits'), bal: H.indexOf('running balance')};
  if ([c.date, c.type, c.cost, c.credit].some(function (x) { return x < 0; })) throw new Error('Headers not recognised: ' + H.join(' | '));
  const num = function (s) { const n = Number(String(s).replace(/[^0-9.\-]/g, '')); return isNaN(n) ? 0 : n; };

  // عمود Credits في تقرير جوجل: السالب يقلل المستحق علينا (دفعة أو رصيد)، والموجب يزيده (استرداد دفعة أو سحب رصيد)
  // مفتاح الحركة = النوع واليوم والمبلغ بإشارته وترتيبها بين المتساوية. النص والرصيد الجاري قد يتغيران في تصدير جديد
  const events = [], seen = {}, seenOld = {};
  const nth = function (m, base) { m[base] = (m[base] || 0) + 1; return m[base] > 1 ? base + '#' + m[base] : base; };
  const addTx = function (kind, tag, day, amt, sign, oldAmt, r, text) {
    events.push({ kind: kind, day: day, amt: amt, sign: sign, text: text, key: nth(seen, [tag, day, sign * amt].join('|')),
      old: nth(seenOld, [tag, day, text.slice(0, 40), oldAmt, c.bal >= 0 ? r[c.bal] : ''].join('|')) });   // شكل المفتاح قبل يناير 2027
  };
  v.slice(1).forEach(function (r, i) {
    const day = gadsDay_(raw[i + 1][c.date], r[c.date], sheetTz);
    if (!day) { if (String(r[c.date]).trim()) badDates++; return; }
    const text = (String(r[c.type]) + ' ' + String(c.desc >= 0 ? r[c.desc] : '')).trim();
    const low = text.toLowerCase();
    const cost = num(r[c.cost]), credit = num(r[c.credit]);

    if (/declin|fail|reject|insufficient/.test(low)) return;          // دفعة فاشلة
    if (/payment/.test(low)) {                                         // سداد
      let amt = Math.abs(credit || cost);
      if (!amt) { const m = text.match(/for\s+([\d,]+\.?\d*)/i); if (m) amt = num(m[1]); }
      addTx(credit > 0 ? 'REFUND' : 'PAY', 'PAY', day, amt, credit > 0 ? -1 : 1, amt, r, text);
    } else if (credit !== 0) {                                         // رصيد/تسوية
      addTx('CREDIT', 'CR', day, Math.abs(credit), credit < 0 ? 1 : -1, credit, r, text);
    } else if (cost && !/campaign/i.test(r[c.type])) {                  // ضريبة أو رسم: ليس ضمن مصروف GADS
      addTx('FEE', 'FEE', day, Math.abs(cost), cost > 0 ? 1 : -1, cost, r, text);
    }                                                                  // صفوف الحملات تُترك: مصروفها من ورقة GADS
  });
  if (badDates) out_('WARN', 'WARN: ' + badDates + ' صف في GADS_TX تم تخطيه لأن التاريخ غير مفهوم. اجعل عمود Date تاريخًا حقيقيًا أو بصيغة yyyy-MM-dd.');
  return events;
}
// التاريخ من الخلية نفسها لو تاريخ حقيقي، أو من النص لو yyyy-MM-dd أو صيغة يفهمها JavaScript
function gadsDay_(rawVal, disp, tz) {
  if (rawVal instanceof Date && !isNaN(rawVal)) return Utilities.formatDate(rawVal, tz, 'yyyy-MM-dd');
  const s = String(disp || rawVal || '').trim();
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  const sl = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);   // 11/19/2026 (شهر/يوم) زي الأول، و19/11/2026 لو أول رقم > 12
  if (sl) {
    const a = Number(sl[1]), b = Number(sl[2]);
    const mon = a > 12 ? b : a, day = a > 12 ? a : b;
    return mon > 12 || day > 31 ? '' : sl[3] + '-' + ('0' + mon).slice(-2) + '-' + ('0' + day).slice(-2);
  }
  const d = new Date(s);
  return isNaN(d) ? '' : Utilities.formatDate(d, 'Africa/Cairo', 'yyyy-MM-dd');
}
function hash_(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; }
function gadsSync50Dry()  { return gadsSync50(true); }
function gadsSync50Post() { return gadsSync50(dryRun_('GADS_DRY_RUN')); }
