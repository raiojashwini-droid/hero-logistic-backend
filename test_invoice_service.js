/**
 * Pure calculation tests for src/services/InvoiceService.js (no database writes or reads).
 * Run: node test_invoice_service.js
 */
const { _internal: S } = require('./src/services/InvoiceService');

let passed = 0;
let failed = 0;
const eq = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) passed++; else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`}`);
};

const TAX = 0.10;
const car = (id, extra = {}) => ({ id, make: 'Toyota', model: 'Corolla', year: 2022, vin: `VIN${id}`, customerId: extra.customerId || 'A', dropoffStopId: extra.drop || null, notes: JSON.stringify({ itemCharge: extra.charge || '' }), unitPrice: 0 });
const customerA = { id: 'A', name: 'ABC Motors' };
const customerB = { id: 'B', name: 'XYZ Cars' };

const run = ({ load, customer = customerA, single = true, mode = 'EXCLUSIVE', grouping = 'Per load', customAmount = null }) => {
  const pricing = S.priceCustomerOnLoad({ load, customer, isSingleCustomer: single, customerGstMode: mode, profileModes: {}, customAmount });
  const taxRate = mode === 'FREE' ? 0 : TAX;
  const groups = S.buildGroups({ load, pricing, grouping: S.normalizeGrouping(grouping), taxRate });
  return { pricing, groups, totals: groups.map(g => S.sumLines(g.lines)) };
};

// Load: 3 cars, rate $900 entered on Create Load (stored as pricingSnapshot.totalExGst)
const load3 = { id: 'L1', loadRef: 'PO-1', items: [car('1'), car('2'), car('3')], pricingSnapshot: { totalExGst: 900 } };

console.log('\n--- Per load, GST exclusive (default) ---');
let r = run({ load: load3 });
eq('1 invoice', r.groups.length, 1);
eq('subtotal 900, GST 90, total 990', r.totals[0], { subtotal: 900, gst: 90, total: 990 });

console.log('\n--- Per item ---');
r = run({ load: load3, grouping: 'Per item' });
eq('3 invoices', r.groups.length, 3);
eq('each 300 + 30 = 330', r.totals, [{ subtotal: 300, gst: 30, total: 330 }, { subtotal: 300, gst: 30, total: 330 }, { subtotal: 300, gst: 30, total: 330 }]);

console.log('\n--- Per delivery (2 drops) ---');
const load2drops = { ...load3, items: [car('1', { drop: 'S1' }), car('2', { drop: 'S1' }), car('3', { drop: 'S2' })] };
r = run({ load: load2drops, grouping: 'Per delivery' });
eq('2 invoices', r.groups.length, 2);
eq('drop1 600+60, drop2 300+30', r.totals, [{ subtotal: 600, gst: 60, total: 660 }, { subtotal: 300, gst: 30, total: 330 }]);

console.log('\n--- Price entered INCLUDING GST ---');
r = run({ load: { ...load3, pricingSnapshot: { totalExGst: 990 } }, mode: 'INCLUSIVE' });
eq('total stays 990 (900 + 90)', r.totals[0], { subtotal: 900, gst: 90, total: 990 });

console.log('\n--- GST free customer ---');
r = run({ load: load3, mode: 'FREE' });
eq('no GST', r.totals[0], { subtotal: 900, gst: 0, total: 900 });

console.log('\n--- Uneven split is cent-exact ---');
r = run({ load: { ...load3, pricingSnapshot: { totalExGst: 1000 } }, grouping: 'Per item' });
eq('3 items sum to 1000 ex GST', r.totals.reduce((s, t) => Math.round((s + t.subtotal) * 100) / 100, 0), 1000);

console.log('\n--- Multi-customer load uses each customer\'s own item charges ---');
const multi = { id: 'L2', loadRef: 'PO-2', items: [car('1', { customerId: 'A', charge: '250' }), car('2', { customerId: 'B', charge: '400' }), car('3', { customerId: 'B', charge: '400' })], pricingSnapshot: {} };
const ra = run({ load: multi, customer: customerA, single: false });
const rb = run({ load: multi, customer: customerB, single: false });
eq('A: 250 + 25', ra.totals[0], { subtotal: 250, gst: 25, total: 275 });
eq('B: 800 + 80', rb.totals[0], { subtotal: 800, gst: 80, total: 880 });

console.log('\n--- Multi-customer: per-customer breakdown from Create Load ---');
const multiSnap = { id: 'L3', loadRef: 'PO-3', items: [car('1', { customerId: 'A' }), car('2', { customerId: 'B' })], pricingSnapshot: { billingSnapshots: [{ customerId: 'A', charge: 500 }, { customerId: 'B', charge: 700 }] } };
eq('A from breakdown: 500 + 50', run({ load: multiSnap, customer: customerA, single: false }).totals[0], { subtotal: 500, gst: 50, total: 550 });

console.log('\n--- No price anywhere: flagged, never invented ---');
r = run({ load: { id: 'L4', loadRef: 'PO-4', items: [car('1')], pricingSnapshot: {} } });
eq('source MISSING', r.pricing.source, 'MISSING');
eq('amount 0 (no $350/$450 fallback)', r.totals[0], { subtotal: 0, gst: 0, total: 0 });

console.log('\n--- Agreed rate passed by caller wins for single customer ---');
r = run({ load: load3, customAmount: 1200 });
eq('1200 + 120', r.totals[0], { subtotal: 1200, gst: 120, total: 1320 });

console.log('\n--- Server-built snapshot (already ex GST) ---');
r = run({ load: { ...load3, pricingSnapshot: { snapshotDate: 'x', gstPercent: 10, totalExGst: 0, gst: 50, totalIncGst: 550 } }, mode: 'INCLUSIVE' });
eq('500 + 50 (not divided again)', r.totals[0], { subtotal: 500, gst: 50, total: 550 });

console.log('\n--- Grouping / terms parsing ---');
eq('Weekly is periodic', S.normalizeGrouping('Weekly'), { kind: 'PERIODIC', period: 'weekly' });
eq('Per customer -> per load', S.normalizeGrouping('Per customer'), { kind: 'LOAD' });
const from = new Date('2026-12-10T00:00:00Z');
eq('Due immediately', S.computeDueDate('Due immediately', null, from).toISOString().slice(0, 10), '2026-12-10');
eq('30 days', S.computeDueDate('30 days', null, from).toISOString().slice(0, 10), '2027-01-09');
eq('Customer terms 14 Days EOM', S.computeDueDate(null, '14 Days EOM', from).toISOString().slice(0, 10), '2027-01-14');

console.log('\n--- Billing-rule readiness (POD / PO / approval / trigger) ---');
const R = (load, rule, items = load.items || []) => S.evaluateCustomerReadiness({ load, rule, custItems: items });
const codes = (r) => r.reasons.map(x => x.code);
const delivered = { status: 'DELIVERED', billingStatus: 'READY_TO_INVOICE', loadRef: 'LD-77', notes: '', items: [{ status: 'DELIVERED' }], deliveryPods: [], documents: [] };
eq('no rule: ready on delivery', R(delivered, null).ready, true);
eq('not delivered: never ready', codes(R({ ...delivered, status: 'IN_TRANSIT' }, null)), ['NOT_DELIVERED']);
eq('POD required, none: held', codes(R(delivered, { podRequired: true })), ['MISSING_POD']);
eq('POD required, signature POD exists: ready', R({ ...delivered, deliveryPods: [{ id: 'p' }] }, { podRequired: true }).ready, true);
eq('POD required, POD photo document: ready', R({ ...delivered, documents: [{ type: 'POD_PHOTO' }] }, { podRequired: true }).ready, true);
eq('trigger "POD received" without POD: held', codes(R(delivered, { invoiceTrigger: 'POD received' })), ['MISSING_POD']);
eq('PO required, ref LD-77: held', codes(R(delivered, { customerPoRequired: true })), ['MISSING_PO']);
eq('PO required, ref PO-12548: ready', R({ ...delivered, loadRef: 'PO-12548' }, { customerPoRequired: true }).ready, true);
eq('manual approval: held', codes(R(delivered, { requireManualApproval: true })), ['PENDING_APPROVAL']);
eq('trigger "Manually approved": held', codes(R(delivered, { invoiceTrigger: 'Manually approved' })), ['PENDING_APPROVAL']);
eq('approved load: released', R({ ...delivered, billingStatus: 'APPROVED' }, { requireManualApproval: true, podRequired: true }).ready, true);
eq('"All items delivered" with a pending item: held', codes(R({ ...delivered, items: [{ status: 'DELIVERED' }, { status: 'PENDING' }] }, { invoiceTrigger: 'All items delivered' })), ['ITEMS_PENDING']);
eq('auto-create off: held until approved', codes(R(delivered, { autoCreateInvoice: false })), ['AUTO_CREATE_OFF']);
eq('include job photos is NOT a blocker', R(delivered, { includeJobPhotos: true }).ready, true);

console.log('\n--- Auto-send (invoice reaches the customer when load is done) ---');
eq('no billing rule: SENT', S.autoSendFor(null), true);
eq('rule with auto-send ON: SENT', S.autoSendFor({ autoSendInvoice: true }), true);
eq('rule with auto-send OFF: DRAFT', S.autoSendFor({ autoSendInvoice: false }), false);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
