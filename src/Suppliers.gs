/*********************************************************
 * Suppliers.gs — الموردون: المستحق لكل مورد وفواتيره المفتوحة (للعرض فقط)
 *
 * تُقرأ الأرصدة والفواتير من QBO كل مرة، ولا تُخزَّن نسخة منها هنا.
 * لا يكتب هذا الملف شيئًا في QBO: السداد يُسجَّل من QuickBooks نفسه.
 *********************************************************/

function supBills_() {
  return qboAll_('Bill', "Balance > '0'").map(function (b) {
    return { v: String((b.VendorRef || {}).value || ''), id: String(b.Id), no: b.DocNumber || '', d: b.TxnDate || '', total: payR2_(b.TotalAmt || 0), bal: payR2_(b.Balance || 0) };
  }).sort(function (a, b) { return a.d < b.d ? -1 : a.d > b.d ? 1 : Number(a.id) - Number(b.id); });
}
const supSum_ = function (list) { return payR2_(list.reduce(function (s, b) { return s + b.bal; }, 0)); };

// كل مورد عليه أو ليه رصيد. bal: رصيد QBO، open: مجموع الفواتير المفتوحة (الفرق = رصيد افتتاحي أو إشعار دائن أو دفعة مقدمة)
function supList_() {
  const by = {};
  supBills_().forEach(function (b) { (by[b.v] = by[b.v] || []).push(b); });
  return qboAll_('Vendor').map(function (v) {
    const bills = by[v.Id] || [];
    return { id: String(v.Id), name: v.DisplayName || '', bal: payR2_(v.Balance || 0), open: supSum_(bills), bills: bills };
  }).filter(function (v) { return v.bal || v.bills.length; }).sort(function (a, b) { return b.bal - a.bal; });
}

function suppliersCheck() {
  const list = supList_();
  list.forEach(function (v) { out_('', v.name + ' | ' + v.bal + ' | ' + v.bills.length + ' فاتورة'); });
  return { ok: true, suppliers: list.length, total: payR2_(list.reduce(function (s, v) { return s + Math.max(0, v.bal); }, 0)) };
}
function api_suppliers(t) {
  auth_(t);
  return { list: supList_() };
}
