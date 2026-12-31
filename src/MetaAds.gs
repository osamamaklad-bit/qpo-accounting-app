/* ============================================================
 * مصروف ميتا اليومي (بديل الـ Charges بعد ما فيسبوك قفل transactions)
 *
 * بيقرا مصروف كل يوم من Insights ويرحّل قيد واحد لكل يوم بعد ما اليوم يخلص:
 *   مدين  QBO_META_EXPENSE_ACCOUNT_ID   (مصروف إعلانات ميتا)
 *   دائن  QBO_META_CLEARING_ACCOUNT_ID  (ميتا وسيط = المستحق لميتا)
 * وبعده الدفعات (metaPayments_): مدين ميتا الوسيط / دائن QBO_META_PAYMENT_ACCOUNT_ID (نفس حساب دفع جوجل).
 * لو الحساب ده اتربط بـ bank feed في QBO، الدفعة هتظهر هناك كمان: لازم تتطابق مع القيد مش تتسجل تاني.
 * لو ميتا عدّلت مصروف يوم اترحّل (الفرق جنيه أو أكتر) بيظهر تحذير لحد ما القيد يتعدّل في QBO. القيد نفسه مش بيتغير لوحده.
 * الأمان: META_DAYS_PROCESSED + فحص رقم المستند META-yyyy-MM-dd في QBO + GO_LIVE_DATE.
 * ============================================================ */
function metaSpendSync(dryRun) {
  const t0 = Date.now(), p = PropertiesService.getScriptProperties();
  const acc = req_('META_AD_ACCOUNT_ID'), tok = req_('META_TOKEN');
  const tz = 'Africa/Cairo', today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  needGoLive_(dryRun);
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
    if (done.indexOf(day) > -1) { state = 'DONE'; sum.done++; spendChanged_('META-', 'ميتا', day, amt, amounts, sum.changed); }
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
  // مشكلة في الدفعات مش بتوقف المصروف: بتظهر تحذير، والدفعة بتترحّل في التشغيل الجاي
  try { metaPayments_(dryRun, sum, t0 + 270000); }
  catch (e) {
    const msg = String((e && e.message) || e);
    sum.payError = msg.substring(0, 70);
    out_('WARN', 'WARN: لم تُرحَّل كل دفعات ميتا: ' + msg);
  }
  if (!sum.changed.length) delete sum.changed;
  if (!dryRun) p.setProperty('META_DAY_AMOUNTS', fitJson_(amounts));
  if (goLive_()) out_('', 'GO_LIVE_DATE ' + goLive_() + ': لا تُرحَّل الأيام التي قبله');
  return sum;
}
// ميتا وجوجل قد تعدّلان مصروف يوم رُحّل. إذا عُدّل القيد في QBO إلى الرقم الجديد اختفى التحذير وحده.
function spendChanged_(prefix, who, day, amt, amounts, changed) {
  if (amounts[day] === undefined || Math.abs(amounts[day] - amt) < 1) return;
  const je = qboFindByDoc_('journalentry', prefix + day)[0];
  const booked = je ? Number(je.TotalAmt) || qboPayloadTotal_('journalentry', je) : 0;
  if (Math.abs(booked - amt) < 1) { amounts[day] = amt; return; }
  changed.push({ day: day, booked: booked, now: amt });
  out_('WARN', 'WARN: تغيّر مصروف ' + who + ' ليوم ' + day + ': المسجّل في QBO ' + booked + ' والرقم الجديد ' + amt + '. عدّل القيد ' + prefix + day + ' في QuickBooks.');
}
function metaSpendDry()  { return metaSpendSync(true); }
function metaSpendPost() { return metaSpendSync(dryRun_('META_DRY_RUN')); }

/* ------------------------------------------------------------
 * تجربة قراءة دفعات ميتا من سجل نشاط الحساب الإعلاني (act_X/activities).
 * قراءة فقط: مفيش أي كتابة في QBO ولا في Script Properties.
 * extra_data مش متوثقة عند ميتا، فبنعرضها زي ما هي. على حسابنا (ديسمبر 2026): new_value بالقروش + currency + transaction_id.
 * الفلترة حسب نوع الحدث بتتعمل هنا، لأن ميتا مش موثقة فلتر event_type.
 * ------------------------------------------------------------ */
function metaPaymentsTest() {
  const days = 90, r = metaActivities_(days, Date.now() + 240000), found = r.found;
  const sum = { metaCharges: 0, withAmount: 0, days: days, events: r.events };
  found.forEach(function (x) {
    const raw = metaRaw_(x), d = metaExtra_(x), v = d.new_value !== undefined ? d.new_value : d.amount;
    const has = v !== undefined && v !== null && v !== '' && isFinite(Number(v));
    if (x.event_type === 'ad_account_billing_charge') { sum.metaCharges++; if (has) sum.withAmount++; }
    out_('', (x.date_time_in_timezone || x.event_time) + ' | ' + x.event_type +
      (has ? ' | ' + v + ' (= ' + Number(v) / 100 + ' ' + (d.currency || '') + ' إذا كان الرقم بالقروش)' : '') +
      ' | extra_data: ' + metaSafe_(raw).substring(0, 600));
  });
  if (!found.length) out_('', 'لا توجد أحداث دفع في آخر ' + days + ' يومًا.');
  out_('', 'كل أنواع الأحداث وعددها: ' + JSON.stringify(r.types));
  if (r.partial) { sum.partial = true; out_('WARN', 'WARN: توقفت القراءة قبل نهاية السجل، فالقائمة ناقصة.'); }
  out_('', 'قراءة فقط: لم يُرحَّل شيء.');
  return sum;
}

// أحداث الدفع في آخر كام يوم. until: الوقت اللي نقف عنده قبل حد جوجل
function metaActivities_(days, until) {
  const acc = req_('META_AD_ACCOUNT_ID'), tok = req_('META_TOKEN'), now = Date.now();
  let url = 'https://graph.facebook.com/' + APP.META_VERSION + '/act_' + acc + '/activities?limit=100' +
    '&fields=' + encodeURIComponent('event_time,date_time_in_timezone,event_type,extra_data') +
    '&since=' + Math.floor((now - days * 864e5) / 1000) + '&until=' + Math.floor(now / 1000) +
    '&access_token=' + encodeURIComponent(tok);
  const out = { found: [], types: {}, events: 0, partial: false };
  for (let page = 0; url && page < 100 && Date.now() < until; page++) {
    let r;
    try { r = UrlFetchApp.fetch(url, { muteHttpExceptions: true }); }
    catch (e) { throw new Error('Meta activities: ' + metaSafe_((e && e.message) || e)); }   // رسالة جوجل ممكن يكون فيها الرابط بالرمز
    const body = r.getContentText();
    let res; try { res = JSON.parse(body); } catch (e) { res = {}; }
    if (r.getResponseCode() >= 300 || !res.data) throw new Error('Meta activities HTTP ' + r.getResponseCode() + ': ' + metaSafe_(body).substring(0, 400));
    res.data.forEach(function (x) {
      out.events++; out.types[x.event_type] = (out.types[x.event_type] || 0) + 1;
      if (/billing|funding/.test(x.event_type)) out.found.push(x);
    });
    url = res.paging && res.paging.next;
  }
  out.partial = !!url;
  return out;
}
function metaSafe_(s) { const tok = req_('META_TOKEN'); return String(s).split(tok).join('***').split(encodeURIComponent(tok)).join('***'); }
function metaRaw_(x) { return typeof x.extra_data === 'string' ? x.extra_data : JSON.stringify(x.extra_data || ''); }
function metaExtra_(x) { try { return JSON.parse(metaRaw_(x)) || {}; } catch (e) { return {}; } }

/* ------------------------------------------------------------
 * ترحيل دفعات ميتا: قيد لكل عملية (مش لكل يوم، لأن اليوم ممكن يكون فيه أكتر من دفعة).
 *   دفعة:     مدين ميتا الوسيط / دائن حساب الدفع   (MP-...)
 *   استرداد: العكس                                 (MR-...)
 * transaction_id عند ميتا 35 حرف ورقم المستند في QBO آخره 21، فالرقم بصمة من العملية، والعملية نفسها كاملة في الملاحظة.
 * الأمان: META_TX_PROCESSED + فحص رقم المستند في QBO + GO_LIVE_DATE.
 * ------------------------------------------------------------ */
function metaPayments_(dryRun, sum, until) {
  const p = PropertiesService.getScriptProperties();
  const clr = p.getProperty('QBO_META_CLEARING_ACCOUNT_ID'), pay = p.getProperty('QBO_META_PAYMENT_ACCOUNT_ID');
  const r = metaActivities_(35, until);
  if (r.partial) out_('WARN', 'WARN: لم يُقرأ سجل ميتا كاملًا، وقد تنقص دفعات. شغّله مرة أخرى.');
  const done = JSON.parse(p.getProperty('META_TX_PROCESSED') || '[]');
  const KIND = { ad_account_billing_charge: 1, ad_account_billing_refund: -1 };
  sum.payN = 0; sum.paySum = 0;
  if (dryRun && !pay) out_('WARN', 'WARN: لم يُحدَّد QBO_META_PAYMENT_ACCOUNT_ID بعد (الحساب الذي يُدفع منه). يجب تحديده قبل ترحيل الدفعات.');

  const seen = {}, list = [];
  r.found.forEach(function (x) {
    const sign = KIND[x.event_type], time = new Date(x.event_time);
    if (/_failed$|_decline$/.test(x.event_type)) return;             // محاولة سحب فاشلة: مفيش فلوس اتدفعت
    if (!/^ad_account_billing_|^funding_event_successful$/.test(x.event_type)) return;   // إضافة بطاقة أو إعداد حملة: مش دفعة
    const day = isNaN(time) ? '' : Utilities.formatDate(time, 'Africa/Cairo', 'yyyy-MM-dd');
    if (day && beforeGoLive_(day)) return;
    const d = metaExtra_(x), amt = Math.round(Number(d.new_value)) / 100, id = String(d.transaction_id || '');
    if (!sign || !day || !id || !(amt > 0)) {
      out_('WARN', 'WARN: حدث من ميتا لا يُرحَّل تلقائيًا، راجعه يدويًا: ' + (x.event_time || '') + ' | ' + x.event_type + ' | ' + metaSafe_(metaRaw_(x)).substring(0, 300));
      return;
    }
    if (d.currency !== APP.CURRENCY) throw new Error('عملة دفعة ميتا ' + d.currency + ' وليست ' + APP.CURRENCY);
    const doc = (sign > 0 ? 'MP-' : 'MR-') + metaTxKey_(id);
    if (seen[doc]) return;
    seen[doc] = 1; list.push({ day: day, amt: amt, sign: sign, id: id, doc: doc });
  });
  list.sort(function (a, b) { return a.day < b.day ? -1 : a.day > b.day ? 1 : 0; });

  for (let i = 0; i < list.length; i++) {
    const e = list[i], isDone = done.indexOf(e.doc) > -1;
    out_('', e.day + ' | ' + (e.sign > 0 ? 'دفعة' : 'استرداد') + ' | ' + e.amt + ' | ' + e.doc + ' | ' + (isDone ? 'DONE' : dryRun ? 'NEW' : 'POST') + ' | ' + e.id);
    if (isDone) continue;
    if (!dryRun) {
      if (Date.now() > until) { out_('WARN', 'WARN: توقف قبل حد الوقت، شغّله مرة أخرى ليُكمل.'); break; }
      if (!pay) throw new Error('Missing script property: QBO_META_PAYMENT_ACCOUNT_ID');
      const desc = (e.sign > 0 ? 'Meta Ads payment ' : 'Meta Ads refund ') + e.day;
      qboPost_('journalentry', { DocNumber: e.doc, TxnDate: e.day, PrivateNote: desc + ' | ' + e.id,   // بيتأكد الأول إن رقم المستند مش موجود في QBO
        Line: [metaLine_('Debit', e.amt, e.sign > 0 ? clr : pay, desc), metaLine_('Credit', e.amt, e.sign > 0 ? pay : clr, desc)] });
      done.push(e.doc);
      p.setProperty('META_TX_PROCESSED', fitJson_(done.slice(-300)));
    }
    sum.payN++; sum.paySum = Math.round((sum.paySum + e.sign * e.amt) * 100) / 100;
  }
}
function metaTxKey_(id) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, id, Utilities.Charset.UTF_8).slice(0, 8)
    .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}
