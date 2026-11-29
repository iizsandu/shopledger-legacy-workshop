const assert = require('node:assert/strict');
const { test } = require('node:test');
const coupons = require('../lib/coupons');
const invoice = require('../lib/invoice');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');

function billedOrder(items, coupon = '') {
  const { subtotal, discount, tax, total } = pricing.computeTotals(items, coupon);
  return { id: 101, date: '15/06/2024', status: 'completed', items, coupon, subtotal, discount, tax, total };
}

const standardItem = { id: 1, name: 'Coffee', hsn: '0901', price: 400, qty: 1 };
const mixedSlabItems = [
  { id: 2, name: 'Rice', hsn: '1006', price: 750, qty: 2 },
  { id: 3, name: 'Butter', hsn: '0405', price: 500, qty: 1 }
];
const smallItems = [
  { id: 4, name: 'Sample A', price: 0.03, qty: 1 },
  { id: 5, name: 'Sample B', price: 0.03, qty: 1 }
];

test('invoice regression: a mixed-HSN order prints the billed total and GST breakdown', () => {
  const order = billedOrder(mixedSlabItems, 'SAVE10');
  const { total, tax, cgst, sgst, rows } = invoice.computeInvoiceFigures(order);

  assert.deepEqual({ total, tax, cgst, sgst, lines: rows.map(row => [row.gstPercent, row.lineTax]) }, {
    total: 1974.88, tax: 124.88, cgst: 62.44, sgst: 62.44, lines: [[5, 69.38], [12, 55.5]]
  });
});

test('invoice regression: a historical invoice displays saved amounts when current GST differs', () => {
  const order = { ...billedOrder([standardItem]), tax: 40, total: 440 };
  const html = invoice.render(order);

  assert.deepEqual([
    /Invoice Total<\/td><td class="r">₹([\d.]+)/.exec(html)[1],
    /\(Total GST\)<\/td><td class="r">₹([\d.]+)/.exec(html)[1]
  ], ['440.00', '40.00']);
  assert.doesNotMatch(html, /<td class="r">18%<\/td>/);
  assert.match(html, /Historical line GST figures are unavailable/);
  const [row] = reports.getGstReconciliation({ orders: [order] }).rows;
  assert.deepEqual([row.invoiceTotal, row.invoiceTax, row.matched], [440, 40, true]);
});

test('invoice review: displays a rounding adjustment when the saved total differs by a penny', () => {
  const order = {
    ...billedOrder([{ ...standardItem, price: 300.03 }], 'WELCOME'),
    date: '01/06/2021', total: 336.33
  };
  const html = invoice.render(order);

  assert.match(html, /Rounding adjustment<\/td><td class="r">-₹0\.01<\/td>/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹336\.33<\/td>/);
});

test('invoice review: matching GST totals do not verify a pre-HSN order’s line rates', () => {
  const order = {
    ...billedOrder([
      { ...mixedSlabItems[0], price: 0.04, qty: 1 },
      { ...standardItem, price: 400.03 }
    ]),
    date: '01/06/2021'
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.tax, 72.01);
  assert.equal(figures.tax, 72.01);
  assert.deepEqual(figures.rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax]), [[null, null], [null, null]]);
  assert.match(invoice.render(order), /Historical line GST figures are unavailable/);
});

test('invoice review: prints the taxable amount for a discounted line', () => {
  const order = billedOrder(mixedSlabItems, 'SAVE10');
  const html = invoice.render(order);

  assert.ok(html.includes('<th class="r">Taxable Amount</th>'));
  assert.ok(html.includes('<td class="r">₹1387.50</td><td class="r">5%</td><td class="r">₹69.38</td>'));
});

test('invoice follow-up: derives a missing total from the recorded billing amounts', () => {
  const order = {
    ...billedOrder([{ ...mixedSlabItems[0], price: 400, qty: 1 }]),
    date: '01/06/2021', tax: 72, total: undefined
  };

  assert.equal(invoice.computeInvoiceFigures(order).total, 472);
});

test('invoice follow-up: explains a difference caused by rounding line discounts', () => {
  const items = [{ ...standardItem, id: 1, price: 100.10 }, { ...standardItem, id: 2, price: 100.10 }];
  const html = invoice.render(billedOrder(items, 'WELCOME'));

  assert.ok(html.includes('Line taxable amounts total ₹190.18 after rounding each discount. The billed taxable amount is ₹190.19.'));
  assert.ok(html.includes('Invoice Total</td><td class="r">₹224.43</td>'));
});

test('invoice follow-up: retains historical line GST when it agrees with the flat-rate calculation', () => {
  const order = { ...billedOrder([standardItem]), date: '01/06/2021' };
  const [row] = invoice.computeInvoiceFigures(order).rows;

  assert.deepEqual([row.gstPercent, row.lineTax], [18, 72]);
  assert.doesNotMatch(invoice.render(order), /Historical line GST figures are unavailable/);
});

test('invoice follow-up: recognizes unpadded pre-HSN dates', () => {
  const order = {
    ...billedOrder([{ ...mixedSlabItems[0], price: 0.01, qty: 1 }, standardItem]),
    date: '1/6/2021'
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.tax, 72);
  assert.deepEqual([figures.rows[0].gstPercent, figures.rows[0].lineTax], [18, 0]);
});

test('a historical order with no saved GST recovers it from the saved billing amounts', () => {
  const order = {
    ...billedOrder([{ ...mixedSlabItems[0], price: 400, qty: 1 }]),
    date: '01/06/2021', tax: undefined, total: 472
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual([figures.total, figures.tax, figures.rows[0].gstPercent, figures.rows[0].lineTax], [472, 72, 18, 72]);
  assert.doesNotMatch(invoice.render(order), /Billing adjustment/);
});

test('a saved flat-rate GST amount establishes the breakdown for a single historical line', () => {
  const order = {
    ...billedOrder([{ ...mixedSlabItems[0], price: 400, qty: 1 }]),
    date: '01/06/2021', tax: 72, total: 472
  };
  const [line] = invoice.computeInvoiceFigures(order).rows;

  assert.deepEqual([line.taxable, line.gstPercent, line.lineTax], [400, 18, 72]);
});

test('saved GST can establish HSN billing on the transition day', () => {
  const order = { ...billedOrder([{ ...mixedSlabItems[0], price: 400, qty: 1 }]), date: '22/07/2021' };
  const [line] = invoice.computeInvoiceFigures(order).rows;

  assert.deepEqual([line.taxable, line.gstPercent, line.lineTax], [400, 5, 20]);
});

test('reconciliation flags a saved total that differs from the billed components', () => {
  const order = { ...billedOrder([standardItem]), total: 500 };
  const result = reports.getGstReconciliation({ orders: [order] });

  assert.deepEqual([result.rows[0].invoiceTotal, result.rows[0].delta, result.mismatchCount], [472, -28, 1]);
  assert.ok(invoice.render(order).includes('Billing adjustment</td><td class="r">+₹28.00</td>'));
});

test('historical flat-rate line taxes are shown when they add up to recorded GST', () => {
  const items = mixedSlabItems.map((item, i) => ({ ...item, qty: 1, price: (i + 1) * 100 }));
  const order = { ...billedOrder(items), date: '01/06/2021', tax: 54, total: 354 };
  const figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual(figures.rows.map(row => [row.gstPercent, row.lineTax]), [[18, 18], [18, 36]]);
});

test('a transition-day order with no coupon can recover GST without a saved zero discount', () => {
  const order = {
    ...billedOrder([{ ...mixedSlabItems[0], price: 400, qty: 1 }]),
    date: '22/07/2021', tax: undefined, discount: undefined, total: 472
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual([figures.tax, figures.rows[0].gstPercent], [72, 18]);
});

test('missing GST is calculated from the recorded discount even if the coupon rules differ', () => {
  const order = {
    ...billedOrder([{ ...mixedSlabItems[0], price: 400, qty: 1 }], 'FLAT50'),
    tax: undefined, total: undefined, discount: 40
  };
  const figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual([figures.rows[0].taxable, figures.tax, figures.total], [360, 18, 378]);
});

test('historical GST can be recovered without folding bill rounding into tax', () => {
  const order = {
    ...billedOrder([{ ...standardItem, price: 300.10 }], 'WELCOME'),
    date: '01/06/2021', tax: undefined, discount: 15.01, total: 336.42
  };

  assert.equal(invoice.computeInvoiceFigures(order).tax, 51.32);
  assert.ok(invoice.render(order).includes('Rounding adjustment</td><td class="r">+₹0.01</td>'));
});

test('reconciliation checks the line subtotal even when the saved components balance', () => {
  const order = { ...billedOrder([standardItem]), subtotal: 450, total: 522 };
  const [row] = reports.getGstReconciliation({ orders: [order] }).rows;

  assert.deepEqual([row.invoiceTotal, row.delta, row.matched], [472, -50, false]);
});

test('reconciliation accepts rounding that agrees with the historical calculation', () => {
  const order = {
    ...billedOrder([{ ...standardItem, price: 300.10 }], 'WELCOME'),
    date: '01/06/2021', discount: 15.01, tax: 51.32, total: 336.42
  };
  const [row] = reports.getGstReconciliation({ orders: [order] }).rows;

  assert.deepEqual([row.invoiceTotal, row.delta, row.matched], [336.42, 0, true]);
});

test('a missing legacy discount can be recovered before the current coupon cap', () => {
  const order = {
    ...billedOrder([{ ...standardItem, price: 2000 }], 'SAVE10'),
    date: '01/06/2021', discount: undefined, tax: 324, total: 2124
  };

  assert.equal(invoice.computeInvoiceFigures(order).discount, 200);
  assert.doesNotMatch(invoice.render(order), /Billing adjustment/);
});

test('legacy GST recovery follows the original rounding of a half-penny discount', () => {
  const order = {
    ...billedOrder([{ ...standardItem, price: 163.10 }], 'WELCOME'),
    date: '01/06/2021', discount: 8.15, tax: undefined, total: 182.83
  };

  assert.equal(invoice.computeInvoiceFigures(order).tax, 27.89);
});

test('a missing legacy total retains verified historical rounding', () => {
  const order = {
    ...billedOrder([{ ...standardItem, price: 300.10 }], 'WELCOME'),
    date: '01/06/2021', discount: 15.01, tax: 51.32, total: undefined
  };

  assert.equal(invoice.computeInvoiceFigures(order).total, 336.42);
});

test('reconciliation independently checks GST when the order records line rates', () => {
  const order = { ...billedOrder([{ ...standardItem, gstRate: 18 }]), tax: 40, total: 440 };
  const [row] = reports.getGstReconciliation({ orders: [order] }).rows;

  assert.equal(invoice.computeInvoiceFigures(order).tax, 40);
  assert.deepEqual([row.invoiceTax, row.invoiceTotal, row.delta, row.matched], [72, 472, 32, false]);
});

test('legacy reconciliation uses the original unrounded line sum for coupons', () => {
  const items = [{ ...standardItem, price: 123.37 }, { ...standardItem, id: 2, price: 14.91, qty: 3 }];
  const order = {
    ...billedOrder(items, 'WELCOME'), date: '12/06/2021', subtotal: 168.10,
    discount: 8.41, tax: 28.75, total: 188.45
  };
  const [row] = reports.getGstReconciliation({ orders: [order] }).rows;

  assert.deepEqual([row.invoiceTotal, row.delta, row.matched], [188.45, 0, true]);
});

test('a missing legacy GST amount does not absorb an unexplained billing discrepancy', () => {
  const order = { ...billedOrder([standardItem]), date: '20/07/2021', tax: undefined, total: 390 };
  const [row] = reports.getGstReconciliation({ orders: [order] }).rows;

  assert.equal(invoice.computeInvoiceFigures(order).tax, 72);
  assert.deepEqual([row.invoiceTotal, row.delta, row.matched], [472, 82, false]);
});

test('the saved transition-day total distinguishes HSN from equal flat-rate GST', () => {
  const items = [{ ...mixedSlabItems[0], price: 0.01, qty: 1 }, { ...standardItem, price: 1.09 }];
  const order = { ...billedOrder(items, 'WELCOME'), date: '22/07/2021' };

  assert.equal(order.tax, 0.19);
  assert.equal(order.total, 1.23);
  assert.deepEqual(invoice.computeInvoiceFigures(order).rows.map(row => row.gstPercent), [5, 18]);
});

test('checkout and invoice agree on a full-price item with the default GST rate', () => {
  const order = billedOrder([{ ...standardItem, hsn: '' }]);
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.total, 472);
  assert.equal(order.tax, 72);
  assert.equal(figures.total, 472);
  assert.equal(figures.tax, 72);
  assert.deepEqual([figures.cgst, figures.sgst], [36, 36]);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('invoice uses the billed HSN rates and the capped checkout discount', () => {
  const { lines, ...billed } = pricing.computeTotals(mixedSlabItems, 'SAVE10');
  assert.deepEqual(billed, {
    subtotal: 2000, discount: 150, taxable: 1850, tax: 124.88,
    cgst: 62.44, sgst: 62.44, total: 1974.88
  });
  assert.deepEqual(lines.map(({ gstPercent, discount, taxable, tax }) => ({ gstPercent, discount, taxable, tax })), [
    { gstPercent: 5, discount: 112.5, taxable: 1387.5, tax: 69.38 },
    { gstPercent: 12, discount: 37.5, taxable: 462.5, tax: 55.5 }
  ]);

  const { rows, ...printed } = invoice.computeInvoiceFigures(billedOrder(mixedSlabItems, 'SAVE10'));
  assert.deepEqual(printed, {
    subtotal: 2000, discount: 150, tax: 124.88, cgst: 62.44, sgst: 62.44, total: 1974.88,
    balanceTax: 124.88, balanceTotal: 1974.88
  });
  assert.deepEqual(rows.map(({ hsn, gstPercent, lineTax }) => ({ hsn, gstPercent, lineTax })), [
    { hsn: '1006', gstPercent: 5, lineTax: 69.38 },
    { hsn: '0405', gstPercent: 12, lineTax: 55.5 }
  ]);
});

test('printable invoice shows the billed amounts without a reconciliation notice', () => {
  const html = invoice.render(billedOrder(mixedSlabItems, 'SAVE10'));

  const riceGstCells = '<td>1006</td><td class="r">2</td><td class="r">₹750.00</td>' +
    '<td class="r">₹1387.50</td><td class="r">5%</td><td class="r">₹69.38</td>';
  assert.ok(html.includes(riceGstCells), 'Expected the rice line to display 5% GST and ₹69.38 tax');
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹124\.88<\/td>/);
  assert.match(html, /Coupon Discount \(SAVE10\)<\/td><td[^>]*>-₹150\.00<\/td>/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹1974\.88<\/td>/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('a flat coupon lowers taxable value on the invoice as it does at checkout', () => {
  const order = billedOrder([standardItem], 'FLAT50');
  const figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual({ discount: order.discount, tax: order.tax, total: order.total },
    { discount: 50, tax: 63, total: 413 });
  assert.deepEqual({ discount: figures.discount, tax: figures.tax, total: figures.total },
    { discount: 50, tax: 63, total: 413 });
});

test('invoice retains the billed amounts when a stored coupon is below the checkout minimum', () => {
  const order = { ...billedOrder([standardItem]), coupon: 'SAVE10' };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(coupons.validate(order.coupon, order.subtotal).valid, false);
  assert.equal(figures.discount, 0);
  assert.equal(figures.total, 472);
});

test('invoice retains the billed amounts when a stored coupon is inactive', () => {
  const order = { ...billedOrder([{ ...standardItem, price: 1500 }]), coupon: 'DIWALI20' };
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(coupons.validate(order.coupon, order.subtotal).valid, false);
  assert.equal(figures.discount, 0);
  assert.equal(figures.total, 1770);
});

test('invoice uses the checkout interpretation of zero, fractional, and percentage GST rates', () => {
  const items = [0, 0.05, 5].map((gstRate, index) => ({
    ...standardItem, id: index + 1, price: 100, gstRate
  }));
  const billed = pricing.computeTotals(items);
  const printed = invoice.computeInvoiceFigures(billedOrder(items));

  assert.deepEqual(billed.lines.map(({ gstPercent, tax }) => [gstPercent, tax]), [[0, 0], [5, 5], [5, 5]]);
  assert.deepEqual(printed.rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax]), [[0, 0], [5, 5], [5, 5]]);
  assert.equal(billed.tax, 10);
  assert.equal(printed.tax, 10);
});

test('invoice sums the same rounded line taxes as checkout', () => {
  const order = billedOrder(smallItems);
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.tax, 0.02);
  assert.equal(order.total, 0.08);
  assert.deepEqual(figures.rows.map(({ lineTax }) => lineTax), [0.01, 0.01]);
  assert.equal(figures.tax, 0.02);
  assert.deepEqual([figures.cgst, figures.sgst], [0.01, 0.01]);
  assert.equal(figures.total, 0.08);
});

test('a percentage discount with matching totals also reconciles GST', () => {
  const order = billedOrder([{ ...standardItem, price: 1000 }], 'SAVE10');
  const result = reports.getGstReconciliation({ orders: [order] });
  const [row] = result.rows;

  assert.equal(result.mismatchCount, 0);
  assert.equal(result.totalDelta, 0);
  assert.equal(row.matched, true);
  assert.deepEqual([row.ledgerTotal, row.invoiceTotal], [1062, 1062]);
  assert.deepEqual([row.ledgerTax, row.invoiceTax], [162, 162]);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('reconciliation skips cancelled orders and matches active invoice figures', () => {
  const orders = [
    billedOrder(mixedSlabItems, 'SAVE10'),
    { ...billedOrder(smallItems), id: 102 },
    { ...billedOrder([standardItem]), id: 103 },
    { ...billedOrder(mixedSlabItems, 'SAVE10'), id: 104, status: 'cancelled' }
  ];
  const { rows, ...summary } = reports.getGstReconciliation({ orders });

  assert.deepEqual(summary, { totalChecked: 3, mismatchCount: 0, totalDelta: 0 });
  assert.deepEqual(rows.map(({ orderId, delta, matched }) => ({ orderId, delta, matched })), [
    { orderId: 101, delta: 0, matched: true },
    { orderId: 102, delta: 0, matched: true },
    { orderId: 103, delta: 0, matched: true }
  ]);
});
