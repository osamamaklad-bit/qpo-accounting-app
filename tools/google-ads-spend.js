/**
 * مصروف إعلانات جوجل اليومي ← ورقة GADS (التاريخ، المبلغ، العملة).
 * يُلصق في حساب Google Ads: Tools ← Bulk actions ← Scripts، ويعمل مرة كل يوم.
 * في كل مرة يراجع آخر 35 يومًا: يضيف اليوم الناقص، ويحدّث اليوم الذي عدّلته جوجل. لا يلمس ما هو أقدم.
 * 35 يومًا لأن جوجل قد تعدّل التكلفة خلال دورة الفوترة (شهر).
 */
var SHEET_ID = 'PUT_SHEET_ID_HERE';
var DAYS = 35;

function main() {
  var ss = SpreadsheetApp.openById(SHEET_ID), sh = ss.getSheetByName('GADS') || ss.insertSheet('GADS');
  var acc = AdsApp.currentAccount(), tz = acc.getTimeZone(), cur = acc.getCurrencyCode(), sheetTz = ss.getSpreadsheetTimeZone();

  // أيام الفترة، من الأقدم إلى أمس (اليوم الحالي لم ينته بعد). الحساب بالتقويم حتى لا يتأثر بالتوقيت الصيفي
  var p = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd').split('-'), days = [];
  for (var i = DAYS; i >= 1; i--) days.push(new Date(Date.UTC(+p[0], p[1] - 1, p[2] - i)).toISOString().slice(0, 10));

  var cost = {}, found = 0;
  var it = AdsApp.search("SELECT segments.date, metrics.cost_micros FROM customer WHERE segments.date BETWEEN '" + days[0] + "' AND '" + days[days.length - 1] + "'");
  while (it.hasNext()) {
    var r = it.next(), m = r.metrics && r.metrics.costMicros;
    if (m === undefined || m === null) continue;   // لا رقم: لا نكتب صفرًا فوق مبلغ موجود
    cost[r.segments.date] = (cost[r.segments.date] || 0) + Number(m) / 1e6;
    found++;
  }

  // صفوف كل يوم في الورقة. الخلية قد تكون تاريخًا حقيقيًا أو نصًا
  var rows = {}, last = sh.getLastRow(), vals = last ? sh.getRange(1, 1, last, 2).getValues() : [];
  vals.forEach(function (v, n) {
    var d = v[0] instanceof Date ? Utilities.formatDate(v[0], sheetTz, 'yyyy-MM-dd') : String(v[0]).trim();
    (rows[d] = rows[d] || []).push({ row: n + 1, amount: Number(v[1]) || 0 });
  });

  var added = 0, updated = 0;
  days.forEach(function (d) {
    if (!rows[d]) { sh.appendRow([d, cost[d] || 0, cur]); added++; return; }
    rows[d].forEach(function (x) {
      if (cost[d] === undefined) {   // لا ترسل جوجل صفًا لليوم الذي بلا نشاط. لا نمسح مبلغًا موجودًا بسبب ذلك
        if (x.amount) Logger.log(d + ': لم ترسل جوجل بيانات، وبقي المبلغ ' + x.amount);
        return;
      }
      if (Math.abs(x.amount - cost[d]) < 0.005) return;
      sh.getRange(x.row, 2).setValue(cost[d]);
      Logger.log(d + ': ' + x.amount + ' ← ' + cost[d]);
      updated++;
    });
  });
  Logger.log('أيام فيها بيانات: ' + found + ' · أُضيف: ' + added + ' · حُدّث: ' + updated);
}
