/*********************************************************
 * Backup.gs — نسخة أسبوعية من بيانات التطبيق اللي ملهاش نسخة في مكان تاني
 *
 * بتتحفظ في شيت خاص بصاحب السكريبت، تاب لكل نسخة، وآخر 12 نسخة بس:
 *   بنود الرواتب والسلف وكشوفها، أنواع المصروف والشركاء، علامات اللي اترحّل، والإعدادات العادية.
 * المفاتيح السرية وكلمة السر والجلسات عمرها ما بتتكتب في الشيت.
 *
 * الاسترجاع: بنود الرواتب والسلف وأنواع الخزنة بترجع زي النسخة. علامات الترحيل بتتجمع مع الموجود
 * ومش بيتشال منها حاجة، عشان مفيش قيد يتكرر. الإعدادات: الناقص بس بيتملي. وقبله بتتاخد نسخة من الوضع الحالي.
 *********************************************************/

const BACKUP = { NAME: 'PetFriend QBO – نسخة احتياطية', KEEP: 12, ID: 'APP_BACKUP_SHEET_ID',
  REPLACE: ['PAYROLL_ITEMS', 'PAYROLL_ADV_HIST', 'CASH_SETUP'] };
const BACKUP_TAB = /^\d{4}-\d{2}-\d{2} \d{2}\.\d{2}( \(\d+\))?$/;

// قايمة سماح: أي مفتاح مش معروف مش بيتكتب، لأنه ممكن يكون سري
function backupKeep_(k, v) {
  if (/^APP_/.test(k) || /^PQ_Q_/.test(k) || k === 'PAYROLL_REV' || SECRET_KEYS.indexOf(k) > -1) return false;
  if (/(token|key|secret|password|pass|sig)=/i.test(v) || /\/\/[^/\s]*@/.test(v)) return false;   // رابط جواه مفتاح
  return isProtectedKey_(k) || SHARED_PROPS.indexOf(k) > -1 || JOBS.some(function (j) { return j.props.indexOf(k) > -1; });
}

function backupSheet_(create) {
  const P = PropertiesService.getScriptProperties(), id = P.getProperty(BACKUP.ID);
  if (id) { try { return SpreadsheetApp.openById(id); } catch (e) {} }
  // الخصائص اتمسحت كلها؟ بندوّر على الشيت بالاسم
  const f = DriveApp.searchFiles("title = '" + BACKUP.NAME + "' and 'me' in owners and trashed = false");
  if (f.hasNext()) {
    const found = f.next().getId();
    P.setProperty(BACKUP.ID, found);
    return SpreadsheetApp.openById(found);
  }
  if (!create) return null;
  const ss = SpreadsheetApp.create(BACKUP.NAME);
  P.setProperty(BACKUP.ID, ss.getId());
  return ss;
}
function backupTabs_(ss) {
  return ss.getSheets().filter(function (s) { return BACKUP_TAB.test(s.getName()); }).sort(function (a, b) { return a.getName() < b.getName() ? 1 : -1; });
}

function backupNow() {
  const all = PropertiesService.getScriptProperties().getProperties();
  const rows = Object.keys(all).filter(function (k) { return all[k] !== '' && backupKeep_(k, all[k]); }).sort().map(function (k) { return [k, all[k]]; });
  if (!rows.length) throw new Error('مفيش بيانات تتحفظ / Nothing to back up');
  const ss = backupSheet_(true), base = nowStr_().slice(0, 16).replace(':', '.');
  let name = base;
  for (let i = 2; ss.getSheetByName(name); i++) name = base + ' (' + i + ')';
  const sh = ss.insertSheet(name, 0);
  sh.getRange('A:B').setNumberFormat('@');   // نص، عشان الأرقام الطويلة والتواريخ ما تتغيرش
  sh.getRange(1, 1, rows.length + 1, 2).setValues([['Key', 'Value']].concat(rows));
  sh.setFrozenRows(1);
  const tabs = backupTabs_(ss);
  tabs.slice(BACKUP.KEEP).forEach(function (s) { ss.deleteSheet(s); });
  return { ok: true, backup: name, saved: rows.length };
}
function cron_backup() { cronRun_('backup', 'backupNow'); }

function backupRead_(name) {
  if (!BACKUP_TAB.test(String(name))) throw new Error('اسم النسخة غير صحيح');
  const ss = backupSheet_(false), sh = ss && ss.getSheetByName(name);
  if (!sh || sh.getLastRow() < 2) throw new Error('النسخة مش موجودة / Backup not found');
  const out = {};
  sh.getRange(2, 1, sh.getLastRow() - 1, 2).getDisplayValues().forEach(function (r) { if (r[0] && r[1] !== '' && backupKeep_(r[0], r[1])) out[r[0]] = r[1]; });
  return out;
}

// دمج علامات الترحيل: القديم الأول والموجود يغلب، ومفيش علامة موجودة بتتشال
function backupMerge_(cur, old) {
  if (cur === undefined || cur === '') return old;
  let a, b;
  try { a = JSON.parse(cur); b = JSON.parse(old); } catch (e) { return cur; }
  if (Array.isArray(a) && Array.isArray(b)) {
    const key = function (x) { return x && typeof x === 'object' ? String(x.r || x.id || x.key || JSON.stringify(x)) : String(x); }, seen = {};
    a.forEach(function (x) { seen[key(x)] = 1; });
    const add = b.filter(function (x) { return !seen[key(x)]; });
    return add.length ? fitJson_(add.concat(a)) : cur;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const extra = Object.keys(b).filter(function (k) { return !(k in a); });
    if (!extra.length) return cur;
    const m = {};
    extra.forEach(function (k) { m[k] = b[k]; });
    Object.keys(a).forEach(function (k) { m[k] = a[k]; });
    return fitJson_(m);
  }
  return cur;
}
// اللي هيتغير لو النسخة دي رجعت: { المفتاح: القيمة الجديدة }
function backupPlan_(old) {
  const cur = PropertiesService.getScriptProperties().getProperties(), set = {};
  Object.keys(old).forEach(function (k) {
    const v = BACKUP.REPLACE.indexOf(k) > -1 ? old[k] : isProtectedKey_(k) ? backupMerge_(cur[k], old[k]) : (cur[k] ? cur[k] : old[k]);
    if (v !== cur[k]) set[k] = v;
  });
  return set;
}

/* ---------- API للإعدادات ---------- */
function api_backups(t) {
  auth_(t);
  const ss = backupSheet_(false);
  return { url: ss ? ss.getUrl() : '', keep: BACKUP.KEEP, list: ss ? backupTabs_(ss).map(function (s) { return { name: s.getName(), n: Math.max(0, s.getLastRow() - 1) }; }) : [] };
}
function api_backupPreview(t, name) {
  auth_(t);
  const old = backupRead_(name), set = backupPlan_(old), byId = function (s) {
    const m = {};
    try { JSON.parse(s || '[]').forEach(function (x) { m[x.id] = x; }); } catch (e) {}
    return m;
  };
  const a = byId(PropertiesService.getScriptProperties().getProperty('PAYROLL_ITEMS')), b = byId(old.PAYROLL_ITEMS), pay = [];
  if (set.PAYROLL_ITEMS) {
    Object.keys(b).forEach(function (id) {
      const o = b[id], c = a[id];
      if (!c) pay.push({ n: o.name, k: 'back', amount: o.amount, adv: o.advanceBalance || 0 });
      else if (JSON.stringify(c) !== JSON.stringify(o)) pay.push({ n: o.name, k: 'change', amount: [c.amount, o.amount], adv: [c.advanceBalance || 0, o.advanceBalance || 0] });
    });
    Object.keys(a).forEach(function (id) { if (!b[id]) pay.push({ n: a[id].name, k: 'gone' }); });
  }
  const keys = Object.keys(set);
  return { name: name, changes: keys.length, pay: pay, cash: keys.indexOf('CASH_SETUP') > -1,
    marks: keys.filter(function (k) { return isProtectedKey_(k) && BACKUP.REPLACE.indexOf(k) < 0; }).length,
    settings: keys.filter(function (k) { return !isProtectedKey_(k); }) };
}
function api_backupRestore(t, name) {
  auth_(t);
  const r = runLogged_('backup', 'manual', 'backupRestore:' + name, function () {
    const old = backupRead_(name);   // قبل النسخة الجديدة، لأنها ممكن تشيل أقدم تاب
    const before = backupNow().backup;
    return withLock_(function () {
      const set = backupPlan_(old), n = Object.keys(set).length;
      if (set.PAYROLL_ITEMS || set.PAYROLL_ADV_HIST) set.PAYROLL_REV = String(payRev_() + 1);   // أي شاشة رواتب مفتوحة لازم تتحدّث
      PropertiesService.getScriptProperties().setProperties(set, false);
      return { ok: true, restored: n, before: before };
    });
  });
  if (r.status === 'error' || !r.result) throw new Error(r.error || r.summary);
  return r.result;
}
