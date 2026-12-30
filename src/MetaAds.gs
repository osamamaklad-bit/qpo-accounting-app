/* ============================================================
 * مصروف ميتا اليومي (بديل الـ Charges بعد ما فيسبوك قفل transactions)
 *
 * بيقرا مصروف كل يوم من Insights ويرحّل قيد واحد لكل يوم بعد ما اليوم يخلص:
 *   مدين  QBO_META_EXPENSE_ACCOUNT_ID   (مصروف إعلانات ميتا)
 *   دائن  QBO_META_CLEARING_ACCOUNT_ID  (ميتا وسيط = المستحق لميتا)
 * الدفع لميتا (كارت البنك) بيدخل من الـ bank feed في QBO ويتطابق على حساب ميتا الوسيط.
 * لو ميتا عدّلت مصروف يوم اترحّل (الفرق جنيه أو أكتر) بيظهر تحذير لحد ما القيد يتعدّل في QBO. القيد نفسه مش بيتغير لوحده.
 * الأمان: META_DAYS_PROCESSED + فحص رقم المستند META-yyyy-MM-dd في QBO + GO_LIVE_DATE.
 * ============================================================ */
function metaSpendSync(dryRun) {
  const t0 = Date.now(), p = PropertiesService.getScriptProperties();
  const acc = req_('META_AD_ACCOUNT_ID'), tok = req_('META_TOKEN');
  const tz = 'Africa/Cairo', today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const f = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
  const since = f(new Date(Date.now() - 35 * 864e5)), until = f(new Date(Date.now() - 864e5));
  const exp = dryRun ? p.getProperty('QBO_META_EXPENSE_ACCOUNT_ID') : req_('QBO_META_EXPENSE_ACCOUNT_ID');
  const clr = dryRun ? p.getProperty('QBO_META_CLEARING_ACCOUNT_ID') : req_('QBO_META_CLEARING_ACCOUNT_ID');
  if (dryRun && !exp) out_('WARN', 'WARN: لم يُحدَّد QBO_META_EXPENSE_ACCOUNT_ID بعد (حساب مصروف إعلانات ميتا). يجب تحديده قبل الترحيل.');

  // كل الأيام من Insights (مع الصفحات)
  let url = 'https://graph.facebook.com/' + APP.META_VERSION + '/act_' + acc + '/insights?level=account&time_increment=1&limit=100' +
    '&fields=' + encodeURIComponent('spend,account_currency,date_start') +
    '&time_range=' + encodeURIComponent(JSON.stringify({ since: since, until: until })) +
    '&access_token=' + encodeURIComponent(tok);
  const rows = [];
  for (let page = 0; url && page < 10; page++) {
    const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    const body = r.getContentText();
    let res; try { res = JSON.parse(body); } catch (e) { res = {}; }
    if (r.getResponseCode() >= 300 || !res.data) {
      throw new Error('Meta Insights HTTP ' + r.getResponseCode() + ': ' + body.split(tok).join('***').substring(0, 400));
    }
    res.data.forEach(function (x) { rows.push(x); });
    url = res.paging && res.paging.next;
  }
  rows.sort(function (a, b) { return a.date_start < b.date_start ? -1 : 1; });

  // القيود بتترحّل بعملة الشركة من غير تحويل، فحساب إعلاني بعملة تانية هينزل بأرقام غلط
  const other = rows.filter(function (x) { return x.account_currency && x.account_currency !== APP.CURRENCY; })[0];
  if (other) throw new Error('عملة حساب ميتا ' + other.account_currency + ' وليست ' + APP.CURRENCY + ': لم يُرحَّل شيء. / Meta account currency is not ' + APP.CURRENCY);

  const amounts = JSON.parse(p.getProperty('META_DAY_AMOUNTS') || '{}');   // اللي اترحّل لكل يوم، عشان نقارنه بأي تعديل من ميتا
  const done = JSON.parse(p.getProperty('META_DAYS_PROCESSED') || '[]');
  const sum = { dryRun: !!dryRun, days: rows.length, posted: 0, pending: 0, done: 0, beforeGoLive: 0, total: 0, currency: '', changed: [] };
  for (let i = 0; i < rows.length; i++) {
    if (Date.now() - t0 > 270000) { out_('WARN', 'WARN: توقف قبل حد الوقت، شغّله مرة أخرى ليُكمل.'); break; }
    const day = rows[i].date_start, amt = Math.round(Number(rows[i].spend || 0) * 100) / 100;
    sum.currency = rows[i].account_currency || sum.currency;
    if (day >= today || (!amt && !amounts[day])) continue;
    let state;
    if (done.indexOf(day) > -1) { state = 'DONE'; sum.done++; metaCheckChanged_(day, amt, amounts, sum.changed); }
    else if (beforeGoLive_(day)) { state = 'before GO_LIVE_DATE'; sum.beforeGoLive++; }
    else { state = dryRun ? 'NEW' : 'POST'; sum.pending++; sum.total = Math.round((sum.total + amt) * 100) / 100; }
    out_('', day + ' | ' + amt + ' ' + (rows[i].account_currency || '') + ' | ' + state);
    if (state !== 'POST') continue;

    const desc = 'Meta Ads spend ' + day;
    const je = { DocNumber: 'META-' + day, TxnDate: day, PrivateNote: desc + ' | act_' + acc,
      Line: [metaLine_('Debit', amt, exp, desc), metaLine_('Credit', amt, clr, desc)] };
    qboPost_('journalentry', je);   // بيتأكد الأول إن رقم المستند مش موجود في QBO
    done.push(day);
    amounts[day] = amt;
    p.setProperty('META_DAYS_PROCESSED', fitJson_(done.slice(-120)));
    p.setProperty('META_DAY_AMOUNTS', fitJson_(amounts));
    sum.posted++;
  }
  if (!sum.changed.length) delete sum.changed;
  if (!dryRun) p.setProperty('META_DAY_AMOUNTS', fitJson_(amounts));
  if (goLive_()) out_('', 'GO_LIVE_DATE ' + goLive_() + ': لا تُرحَّل الأيام التي قبله');
  return sum;
}
// ميتا ممكن تعدّل مصروف يوم قديم. لو القيد في QBO اتعدّل للرقم الجديد، التحذير بيختفي لوحده.
function metaCheckChanged_(day, amt, amounts, changed) {
  if (amounts[day] === undefined || Math.abs(amounts[day] - amt) < 1) return;
  const je = qboFindByDoc_('journalentry', 'META-' + day)[0];
  const booked = je ? Number(je.TotalAmt) || qboPayloadTotal_('journalentry', je) : 0;
  if (Math.abs(booked - amt) < 1) { amounts[day] = amt; return; }
  changed.push({ day: day, booked: booked, now: amt });
  out_('WARN', 'WARN: عدّلت ميتا مصروف ' + day + ': المسجّل في QBO ' + booked + ' والرقم الجديد ' + amt + '. عدّل القيد META-' + day + ' في QuickBooks.');
}
function metaSpendDry()  { return metaSpendSync(true); }
function metaSpendPost() { return metaSpendSync(dryRun_('META_DRY_RUN')); }

/* ------------------------------------------------------------
 * تجربة قراءة دفعات ميتا من سجل نشاط الحساب الإعلاني (act_X/activities).
 * قراءة فقط: مفيش أي كتابة في QBO ولا في Script Properties.
 * extra_data مش متوثقة عند ميتا، فبنعرضها زي ما هي. التوقع (من مشاريع تانية): new_value بالقروش + currency + transaction_id.
 * الفلترة حسب نوع الحدث بتتعمل هنا، لأن ميتا مش موثقة فلتر event_type.
 * ------------------------------------------------------------ */
function metaPaymentsTest() {
  const t0 = Date.now(), days = 90, acc = req_('META_AD_ACCOUNT_ID'), tok = req_('META_TOKEN');
  const safe = function (s) { return String(s).split(tok).join('***').split(encodeURIComponent(tok)).join('***'); };
  let url = 'https://graph.facebook.com/' + APP.META_VERSION + '/act_' + acc + '/activities?limit=100' +
    '&fields=' + encodeURIComponent('event_time,date_time_in_timezone,event_type,extra_data') +
    '&since=' + Math.floor((t0 - days * 864e5) / 1000) + '&until=' + Math.floor(t0 / 1000) +
    '&access_token=' + encodeURIComponent(tok);
  const found = [], types = {};
  let events = 0;
  for (let page = 0; url && page < 100 && Date.now() - t0 < 240000; page++) {
    let r;
    try { r = UrlFetchApp.fetch(url, { muteHttpExceptions: true }); }
    catch (e) { throw new Error('Meta activities: ' + safe((e && e.message) || e)); }   // رسالة جوجل ممكن يكون فيها الرابط بالرمز
    const body = r.getContentText();
    let res; try { res = JSON.parse(body); } catch (e) { res = {}; }
    if (r.getResponseCode() >= 300 || !res.data) throw new Error('Meta activities HTTP ' + r.getResponseCode() + ': ' + safe(body).substring(0, 400));
    res.data.forEach(function (x) {
      events++; types[x.event_type] = (types[x.event_type] || 0) + 1;
      if (/billing|funding/.test(x.event_type)) found.push(x);
    });
    url = res.paging && res.paging.next;
  }

  const sum = { metaCharges: 0, withAmount: 0, days: days, events: events };
  found.forEach(function (x) {
    const raw = typeof x.extra_data === 'string' ? x.extra_data : JSON.stringify(x.extra_data || '');
    let d; try { d = JSON.parse(raw) || {}; } catch (e) { d = {}; }
    const v = d.new_value !== undefined ? d.new_value : d.amount;
    const has = v !== undefined && v !== null && v !== '' && isFinite(Number(v));
    if (x.event_type === 'ad_account_billing_charge') { sum.metaCharges++; if (has) sum.withAmount++; }
    out_('', (x.date_time_in_timezone || x.event_time) + ' | ' + x.event_type +
      (has ? ' | ' + v + ' (= ' + Number(v) / 100 + ' ' + (d.currency || '') + ' إذا كان الرقم بالقروش)' : '') +
      ' | extra_data: ' + safe(raw).substring(0, 600));
  });
  if (!found.length) out_('', 'لا توجد أحداث دفع في آخر ' + days + ' يومًا.');
  out_('', 'كل أنواع الأحداث وعددها: ' + JSON.stringify(types));
  if (url) { sum.partial = true; out_('WARN', 'WARN: توقفت القراءة قبل نهاية السجل، فالقائمة ناقصة.'); }
  out_('', 'قراءة فقط: لم يُرحَّل شيء.');
  return sum;
}
