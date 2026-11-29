var config = require('../config');
var dates = require('./dates');
var pricing = require('./pricing');
var tax = require('./tax');
var LEGACY_FLAT_GST = 0.18;

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function legacyRound2(amount) {
  return Math.round(amount * 100) / 100;
}

function legacyBilling(items, savedDiscount, code) {
  var subtotal = items.reduce(function (sum, item) { return sum + item.price * item.qty; }, 0);
  var coupon = config.coupons[code];
  var rawDiscount = 0;
  if (coupon && coupon.type === 'percent') rawDiscount = subtotal * coupon.value / 100;
  if (coupon && coupon.type === 'flat') rawDiscount = Math.min(coupon.value, subtotal);
  // The old calculator rounded the discount only after calculating GST and the total.
  if (Number.isFinite(savedDiscount) && legacyRound2(rawDiscount) !== savedDiscount) rawDiscount = savedDiscount;
  var taxable = subtotal - rawDiscount;
  var gst = legacyRound2(taxable * LEGACY_FLAT_GST);
  return { discount: legacyRound2(rawDiscount), tax: gst, total: legacyRound2(taxable + gst) };
}

exports.computeInvoiceFigures = function (order) {
  var items = order.items || [];
  var totals = pricing.computeTotals(items, order.coupon, order.discount);
  var subtotal = Number.isFinite(order.subtotal) ? order.subtotal : totals.subtotal;
  var dateParts = dates.normalizeDateKey(order.date).split('/');
  var dateKey = Number(dateParts[2]) * 10000 + Number(dateParts[1]) * 100 + Number(dateParts[0]);
  // Billing used a flat 18% before the HSN change on 22 July 2021.
  var beforeHsn = dateKey < 20210722;
  var onHsnChange = dateKey === 20210722;
  var legacy = beforeHsn || onHsnChange ? legacyBilling(items, order.discount, order.coupon) : null;
  var legacyTotalMatches = legacy && legacy.total === order.total && totals.total !== order.total;
  var hsnTotalMatches = onHsnChange && totals.total === order.total && legacy.total !== order.total;
  var useLegacyDiscount = !Number.isFinite(order.discount) && (beforeHsn || legacyTotalMatches);
  var discount = useLegacyDiscount ? legacy.discount : totals.discount;
  var taxable = pricing.round2(subtotal - discount);
  var hasSavedTotal = Number.isFinite(order.total);
  var hasRecordedRates = items.length > 0 && items.every(function (it) { return Number.isFinite(it.gstRate); });
  var gst = order.tax;
  if (!Number.isFinite(gst)) {
    gst = !hasRecordedRates && (beforeHsn || legacyTotalMatches) ? legacy.tax : totals.tax;
  }
  var split = tax.splitCgstSgst(gst);

  var useFlatRates = beforeHsn || (onHsnChange && gst === legacy.tax && (gst !== totals.tax || legacyTotalMatches));
  var ambiguousRates = onHsnChange && !useFlatRates && !hsnTotalMatches && gst === legacy.tax && gst === totals.tax && items.some(function (it) {
    return !Number.isFinite(it.gstRate) && tax.getRateForItem(it) !== LEGACY_FLAT_GST;
  });
  var useLegacyTotal = legacy && gst === legacy.tax && discount === legacy.discount &&
    (useFlatRates || legacyTotalMatches);
  var total = hasSavedTotal ? order.total : pricing.round2(taxable + gst);
  if (!hasSavedTotal && useLegacyTotal && subtotal === totals.subtotal) total = legacy.total;

  var breakdown = totals;
  if (useFlatRates) {
    var flatItems = items.map(function (it) {
      return Number.isFinite(it.gstRate) ? it : Object.assign({}, it, { gstRate: LEGACY_FLAT_GST });
    });
    breakdown = pricing.computeTotals(flatItems, order.coupon, discount);
    // A single line carries all of the verified legacy GST, including legacy rounding.
    if (items.length === 1 && !Number.isFinite(items[0].gstRate) && gst === legacy.tax) {
      breakdown.lines[0].tax = gst;
      breakdown.tax = gst;
    }
  }
  var lineGstAvailable = !ambiguousRates && subtotal === breakdown.subtotal && gst === breakdown.tax;
  var balanceTax = hasRecordedRates ? breakdown.tax : gst;
  var balanceTotal = useLegacyTotal && balanceTax === gst ? legacy.total :
    pricing.round2(totals.subtotal - discount + balanceTax);

  var lineRows = items.map(function (it, index) {
    var line = breakdown.lines[index];
    return {
      name: it.name,
      sku: it.sku || '-',
      hsn: it.hsn || '-',
      qty: it.qty,
      price: it.price,
      taxable: lineGstAvailable ? line.taxable : null,
      gstPercent: lineGstAvailable ? line.gstPercent : null,
      line: line.gross,
      lineTax: lineGstAvailable ? line.tax : null
    };
  });

  return {
    subtotal: subtotal,
    discount: discount,
    tax: gst,
    cgst: split.cgst,
    sgst: split.sgst,
    total: total,
    balanceTax: balanceTax,
    balanceTotal: balanceTotal,
    rows: lineRows
  };
};

exports.render = function (order) {
  var calc = exports.computeInvoiceFigures(order);
  var rowsHtml = '';

  calc.rows.forEach(function (r, idx) {
    var taxableAmount = r.taxable === null ? '-' : '₹' + r.taxable.toFixed(2);
    var gstPercent = r.gstPercent === null ? '-' : r.gstPercent + '%';
    var lineTax = r.lineTax === null ? '-' : '₹' + r.lineTax.toFixed(2);
    rowsHtml += '<tr>' +
      '<td>' + (idx + 1) + '</td>' +
      '<td><strong>' + esc(r.name) + '</strong><div style="font-size:11px;color:#64748b">SKU: ' + esc(r.sku) + '</div></td>' +
      '<td>' + esc(r.hsn) + '</td>' +
      '<td class="r">' + r.qty + '</td>' +
      '<td class="r">₹' + r.price.toFixed(2) + '</td>' +
      '<td class="r">' + taxableAmount + '</td>' +
      '<td class="r">' + gstPercent + '</td>' +
      '<td class="r">' + lineTax + '</td>' +
      '<td class="r"><strong>₹' + r.line.toFixed(2) + '</strong></td>' +
      '</tr>';
  });

  var billedTaxable = pricing.round2(calc.subtotal - calc.discount);
  var breakdownNote = '';
  if (calc.rows.some(function (row) { return row.lineTax === null; })) {
    breakdownNote = '<div class="warn-box">' +
      '<strong>Accountant Reconciliation Notice:</strong> Historical line GST figures are unavailable.</div>';
  } else if (calc.rows.length) {
    var lineTaxable = pricing.round2(calc.rows.reduce(function (total, row) { return total + row.taxable; }, 0));
    if (lineTaxable !== billedTaxable) {
      breakdownNote = '<p class="meta">Line taxable amounts total ₹' + lineTaxable.toFixed(2) +
        ' after rounding each discount. The billed taxable amount is ₹' + billedTaxable.toFixed(2) + '.</p>';
    }
  }

  var adjustment = pricing.round2(calc.total - (billedTaxable + calc.tax));
  var adjustmentRow = '';
  if (adjustment) {
    var label = Math.abs(adjustment) <= 0.01 ? 'Rounding adjustment' : 'Billing adjustment';
    var sign = adjustment < 0 ? '-' : '+';
    adjustmentRow = '<tr><td>' + label + '</td><td class="r">' + sign + '₹' + Math.abs(adjustment).toFixed(2) + '</td></tr>';
  }

  return '<!doctype html><html><head><meta charset="utf-8">' +
    '<title>Tax Invoice #' + order.id + ' - ' + esc(config.shop.name) + '</title>' +
    '<style>' +
    'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;background:#f1f5f9;color:#0f172a;margin:0;padding:32px 16px}' +
    '.sheet{max-width:780px;margin:0 auto;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:32px;box-shadow:0 4px 12px rgba(15,23,42,0.06)}' +
    '.hdr{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #0f172a;padding-bottom:18px;margin-bottom:20px}' +
    '.shop-title{font-size:22px;font-weight:700;margin:0 0 4px 0;color:#0f172a}' +
    '.meta{font-size:13px;color:#475569;line-height:1.5}' +
    '.badge{display:inline-block;padding:4px 10px;border-radius:4px;font-size:11px;font-weight:700;text-transform:uppercase;background:#e2e8f0;color:#1e293b}' +
    '.info-grid{display:flex;justify-content:space-between;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:14px 18px;margin-bottom:20px;font-size:13px}' +
    'table{width:100%;border-collapse:collapse;font-size:13px;margin-bottom:20px}' +
    'th{background:#f1f5f9;color:#334155;font-weight:600;text-transform:uppercase;font-size:11px;letter-spacing:0.03em;padding:10px 8px;border-bottom:2px solid #cbd5e1;text-align:left}' +
    'td{padding:10px 8px;border-bottom:1px solid #e2e8f0;vertical-align:top}' +
    '.r{text-align:right}' +
    '.totals-wrap{display:flex;justify-content:flex-end}' +
    '.totals-table{width:320px;font-size:13px}' +
    '.totals-table td{padding:6px 8px;border-bottom:1px solid #f1f5f9}' +
    '.totals-table tr.grand td{font-size:16px;font-weight:700;border-top:2px solid #0f172a;border-bottom:none;padding-top:10px}' +
    '.warn-box{margin-top:20px;padding:12px 16px;background:#fef2f2;border:1px solid #fecaca;border-left:4px solid #dc2626;color:#991b1b;font-size:13px;border-radius:4px}' +
    '.actions{margin-top:24px;padding-top:16px;border-top:1px dashed #cbd5e1;display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#64748b}' +
    '.btn-print{background:#0f172a;color:#fff;border:none;padding:8px 16px;border-radius:5px;cursor:pointer;font-size:13px;font-weight:600}' +
    '@media print{body{background:#fff;padding:0}.sheet{border:none;box-shadow:none;padding:0}.btn-print{display:none}}' +
    '</style></head><body>' +
    '<div class="sheet">' +
    '<div class="hdr">' +
    '<div><h1 class="shop-title">' + esc(config.shop.name) + '</h1>' +
    '<div class="meta">' + esc(config.shop.address) + '<br>Phone: ' + esc(config.shop.phone) + '<br><strong>GSTIN: ' + esc(config.shop.gstin) + '</strong> &middot; State: ' + esc(config.shop.stateCode) + '</div></div>' +
    '<div style="text-align:right"><span class="badge">Tax Invoice</span>' +
    '<h2 style="margin:8px 0 2px 0;font-size:18px">INV-' + order.id + '</h2>' +
    '<div class="meta">Date: ' + esc(order.date) + '<br>Status: ' + esc((order.status || 'completed').toUpperCase()) + '</div></div>' +
    '</div>' +
    '<div class="info-grid">' +
    '<div><strong>Billed To:</strong><br>' + esc(order.customer || 'Walk-in Customer') + '</div>' +
    '<div><strong>Payment Mode:</strong><br>' + esc((order.paymentMode || 'cash').toUpperCase()) + '</div>' +
    '<div><strong>Promo Applied:</strong><br>' + (order.coupon ? esc(order.coupon) : 'None') + '</div>' +
    '</div>' +
    '<table><thead><tr><th>#</th><th>Item Description</th><th>HSN</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Taxable Amount</th><th class="r">GST %</th><th class="r">GST Amt</th><th class="r">Line Gross</th></tr></thead>' +
    '<tbody>' + rowsHtml + '</tbody></table>' +
    '<div class="totals-wrap"><table class="totals-table">' +
    '<tr><td>Gross Subtotal</td><td class="r">₹' + calc.subtotal.toFixed(2) + '</td></tr>' +
    '<tr><td>CGST + SGST (Total GST)</td><td class="r">₹' + calc.tax.toFixed(2) + '</td></tr>' +
    (calc.discount ? '<tr><td>Coupon Discount (' + esc(order.coupon) + ')</td><td class="r" style="color:#16a34a">-₹' + calc.discount.toFixed(2) + '</td></tr>' : '') +
    adjustmentRow +
    '<tr class="grand"><td>Invoice Total</td><td class="r">₹' + calc.total.toFixed(2) + '</td></tr>' +
    '</table></div>' +
    breakdownNote +
    '<div class="actions">' +
    '<span>Computer generated tax invoice &middot; Subject to Pune Jurisdiction</span>' +
    '<button class="btn-print" onclick="window.print()">Print Invoice</button>' +
    '</div>' +
    '</div></body></html>';
};
