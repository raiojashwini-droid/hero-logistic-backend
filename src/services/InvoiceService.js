/**
 * InvoiceService — the ONE place customer invoices are generated from delivered loads.
 *
 * Conventions (match the rest of the app: AccountsPortalController, Customers.jsx):
 *   - CustomerInvoice.amount        = invoice TOTAL INCLUDING GST
 *   - CustomerInvoice.appliedTaxRate = GST rate used (0 for GST-free customers)
 *   - CustomerInvoice.items          = [{ desc, qty, rate, amount (ex GST), gst, total (inc GST) }]
 *
 * Price source (never invented — no hardcoded fallback prices):
 *   - Load rate / agreed rate entered on Create Load (pricingSnapshot.totalExGst, [AGREED_RATE:x])
 *   - Per-item charges (LoadItem.notes.itemCharge, LoadItem.unitPrice)
 *   - Per-customer breakdown from Create Load (pricingSnapshot.billingSnapshots[].charge)
 *   - Server-built pricing snapshot (PricingService.buildLoadPricingSnapshot: has totalIncGst)
 *   If nothing is found, a DRAFT invoice flagged PRICE MISSING with amount 0 is created.
 *
 * GST: prices entered in the UI follow the customer's pricing rule gstTreatment:
 *   "Excluding GST (Add 10%)" (default) | "Including GST" | "GST Free".
 *
 * Grouping (CustomerBillingRule.invoiceGrouping), per customer:
 *   Per load (default; also Per customer / Per PO number) -> 1 invoice per load
 *   Per item     -> 1 invoice per item
 *   Per delivery -> 1 invoice per drop-off stop
 *   Daily / Weekly / Fortnightly / Monthly -> one open DRAFT invoice per period; each delivered
 *                   load is appended to it as a line.
 */
const crypto = require('crypto');
const prisma = require('../utils/prismaClient');

const COMPLETED_STATUSES = ['DELIVERED', 'COMPLETED', 'FULFILLED', 'CLOSED'];
const PERIODIC_GROUPINGS = ['daily', 'weekly', 'fortnightly', 'monthly'];
const DEFAULT_TAX_RATE = 0.10;
const DEFAULT_TERMS_DAYS = 14;

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const toNum = (v) => {
  if (v === null || v === undefined || v === '') return 0;
  const n = parseFloat(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : 0;
};
const parseJson = (v) => {
  if (!v) return null;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch (e) { return null; }
};

// ---------------------------------------------------------------------------
// Rule helpers
// ---------------------------------------------------------------------------
const gstModeOf = (treatment) => {
  const t = String(treatment || '').toUpperCase();
  if (t.includes('FREE') || t.includes('EXEMPT')) return 'FREE';
  if (t.includes('INCL')) return 'INCLUSIVE';
  return 'EXCLUSIVE';
};

// Auto-send unless a billing rule explicitly says no.
const autoSendFor = (rule) => !rule || rule.autoSendInvoice !== false;

const normalizeGrouping = (raw) => {
  const g = String(raw || '').trim().toLowerCase();
  if (PERIODIC_GROUPINGS.includes(g)) return { kind: 'PERIODIC', period: g };
  if (g.includes('item')) return { kind: 'ITEM' };
  if (g.includes('delivery') || g.includes('drop')) return { kind: 'DELIVERY' };
  return { kind: 'LOAD' };
};

/** "Due immediately" | "7 days" | "Net 30" | "14 Days EOM" -> Date */
const computeDueDate = (ruleTerms, customerTerms, from = new Date()) => {
  const terms = String(ruleTerms || customerTerms || '').toLowerCase();
  const due = new Date(from);
  if (terms.includes('immediate')) return due;
  const m = terms.match(/(\d+)/);
  const days = m ? parseInt(m[1], 10) : DEFAULT_TERMS_DAYS;
  if (terms.includes('eom')) {
    // End of the invoice month, then N days
    due.setMonth(due.getMonth() + 1, 0);
  }
  due.setDate(due.getDate() + days);
  return due;
};

const periodKeyFor = (period, date = new Date()) => {
  const d = new Date(date);
  const ymd = (x) => x.toISOString().slice(0, 10);
  if (period === 'daily') return ymd(d);
  if (period === 'monthly') return ymd(d).slice(0, 7);
  // weekly / fortnightly: periods start on Monday
  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  if (period === 'weekly') return ymd(monday);
  // fortnightly: 2-week blocks counted from Monday 2024-01-01
  const epoch = Date.UTC(2024, 0, 1);
  const weeks = Math.floor((monday.getTime() - epoch) / (7 * 24 * 3600 * 1000));
  const start = new Date(epoch + (weeks - (((weeks % 2) + 2) % 2)) * 7 * 24 * 3600 * 1000);
  return ymd(start);
};

const generateInvoiceNumber = async () => {
  const year = new Date().getFullYear();
  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = `INV-${year}-${crypto.randomInt(100000, 1000000)}`;
    const clash = await prisma.customerInvoice.findUnique({ where: { invoiceNumber: candidate }, select: { id: true } }).catch(() => null);
    if (!clash) return candidate;
  }
  return `INV-${year}-${Date.now()}`;
};

// ---------------------------------------------------------------------------
// Line maths
// ---------------------------------------------------------------------------
/** Builds one invoice line from a price as entered, honouring the GST mode. */
const buildLine = ({ desc, rawAmount, mode, taxRate, qty = 1 }) => {
  const rate = mode === 'FREE' ? 0 : taxRate;
  let exGst;
  let gst;
  let total;
  if (mode === 'INCLUSIVE') {
    total = round2(rawAmount);
    exGst = round2(total / (1 + rate));
    gst = round2(total - exGst);
  } else {
    exGst = round2(rawAmount);
    gst = round2(exGst * rate);
    total = round2(exGst + gst);
  }
  return {
    desc,
    qty,
    rate: qty ? round2(exGst / qty) : exGst,
    amount: exGst,
    gst,
    total,
    gstTreatment: mode
  };
};

/** Splits a total into n cent-exact parts (last part absorbs rounding). */
const splitEvenly = (total, n) => {
  if (n <= 1) return [round2(total)];
  const cents = Math.round(total * 100);
  const base = Math.floor(cents / n);
  const parts = Array(n).fill(base);
  parts[n - 1] += cents - base * n;
  return parts.map(c => c / 100);
};

const describeItem = (item, notes) => {
  const vehicle = [item.year, item.make, item.model].filter(Boolean).join(' ').trim();
  const ident = item.vin || item.rego || item.stockRef;
  if (vehicle) return `${vehicle}${ident ? ` (${ident})` : ''}`;
  const generic = notes?.itemDescription || item.description || item.sku;
  if (generic) return `${generic}${item.quantity > 1 ? ` x${item.quantity}` : ''}`;
  return ident ? `Item ${ident}` : 'Freight item';
};

// ---------------------------------------------------------------------------
// Pricing for one customer on one load
// ---------------------------------------------------------------------------
/**
 * Returns { itemPrices: [{ item, desc, raw, mode }], loadLevel: { raw, mode } | null, source, missing }
 * raw amounts are "as entered" and must go through buildLine with their mode.
 */
const priceCustomerOnLoad = ({ load, customer, isSingleCustomer, customerGstMode, profileModes, customAmount }) => {
  const snap = parseJson(load.pricingSnapshot) || {};
  const snapshotList = Array.isArray(snap) ? snap : (Array.isArray(snap.billingSnapshots) ? snap.billingSnapshots : []);

  const allItems = Array.isArray(load.items) ? load.items : [];
  const custItems = isSingleCustomer
    ? allItems
    : allItems.filter(it => String(it.customerId) === String(customer.id));

  const itemEntries = custItems.map(item => {
    const notes = parseJson(item.notes) || {};
    const charge = toNum(notes.itemCharge) || toNum(item.unitPrice);
    const ruleMode = notes.pricingRuleId && profileModes[notes.pricingRuleId] ? profileModes[notes.pricingRuleId] : customerGstMode;
    return { item, notes, desc: describeItem(item, notes), charge, mode: ruleMode };
  });
  const itemChargeSum = itemEntries.reduce((s, e) => s + e.charge, 0);

  // Load-level price as entered on Create Load (rate field) or passed by the caller
  let loadRaw = toNum(customAmount);
  let loadMode = customerGstMode;
  // Rate typed on Create Load is stored as pricingSnapshot.totalExGst (entered under the customer's GST treatment)
  const isServerSnapshot = !!snap.snapshotDate && snap.gstPercent !== undefined;
  if (!loadRaw && !isServerSnapshot) loadRaw = toNum(snap.totalExGst);
  if (!loadRaw && isServerSnapshot) {
    // Server-built snapshot (PricingService.buildLoadPricingSnapshot): GST already resolved, value is ex-GST
    const ex = toNum(snap.totalExGst) || round2(toNum(snap.totalIncGst) - toNum(snap.gst));
    if (ex > 0) {
      loadRaw = ex;
      loadMode = toNum(snap.gst) === 0 ? 'FREE' : 'EXCLUSIVE';
    }
  }
  if (!loadRaw && load.notes && load.notes.includes('[AGREED_RATE:')) {
    const m = load.notes.match(/\[AGREED_RATE:([0-9.]+)/);
    if (m) loadRaw = toNum(m[1]);
  }

  const customerSnap = snapshotList.find(s =>
    String(s.customerId) === String(customer.id) ||
    (s.customerName && customer.name && String(s.customerName).toLowerCase() === String(customer.name).toLowerCase())
  );
  const snapCharge = toNum(customerSnap?.charge);

  // Single customer: the load rate the admin entered is the amount for the run.
  if (isSingleCustomer && loadRaw > 0) {
    return { itemEntries, loadLevel: { raw: loadRaw, mode: loadMode }, source: 'LOAD_RATE' };
  }
  // Item charges (per-item pricing rules / manual item charges)
  if (itemChargeSum > 0) {
    return { itemEntries, loadLevel: null, source: 'ITEM_CHARGES' };
  }
  // Per-customer breakdown saved from Create Load
  if (snapCharge > 0) {
    return { itemEntries, loadLevel: { raw: snapCharge, mode: customerGstMode }, source: 'CUSTOMER_BREAKDOWN' };
  }
  // Multi-customer load with only a whole-load rate: share by item count
  if (!isSingleCustomer && loadRaw > 0 && allItems.length > 0 && custItems.length > 0) {
    const share = round2(loadRaw * (custItems.length / allItems.length));
    return { itemEntries, loadLevel: { raw: share, mode: loadMode }, source: 'LOAD_RATE_SHARE' };
  }
  return { itemEntries, loadLevel: null, source: 'MISSING', missing: true };
};

/** Turns pricing into invoice groups: [{ key, label, lines }] for the customer's grouping. */
const buildGroups = ({ load, pricing, grouping, taxRate }) => {
  const loadLabel = load.loadRef || load.loadNumber || load.id;
  const { itemEntries, loadLevel } = pricing;

  if (pricing.missing) {
    return [{
      key: 'LOAD',
      label: `Load ${loadLabel}`,
      lines: [{ desc: `PRICE MISSING - Load ${loadLabel}: no rate set on the load or its items`, qty: 1, rate: 0, amount: 0, gst: 0, total: 0 }],
      missing: true
    }];
  }

  // Per-item raw prices (load-level prices are shared across items, cent-exact)
  let perItem;
  if (loadLevel) {
    const parts = splitEvenly(loadLevel.raw, Math.max(itemEntries.length, 1));
    perItem = itemEntries.map((e, i) => ({ ...e, raw: parts[i], mode: loadLevel.mode }));
  } else {
    perItem = itemEntries.map(e => ({ ...e, raw: e.charge }));
  }

  const itemLine = (e) => buildLine({ desc: e.desc, rawAmount: e.raw, mode: e.mode, taxRate });

  // PER ITEM
  if (grouping.kind === 'ITEM' && perItem.length > 0) {
    return perItem.map(e => ({
      key: `ITEM:${e.item.id}`,
      label: `${e.desc} - Load ${loadLabel}`,
      lines: [itemLine(e)]
    }));
  }

  // PER DELIVERY (drop-off stop)
  if (grouping.kind === 'DELIVERY' && perItem.length > 0) {
    const groups = new Map();
    perItem.forEach(e => {
      const stopKey = e.item.dropoffStopId || e.notes?.dropStop || 'DEFAULT';
      if (!groups.has(stopKey)) groups.set(stopKey, { stop: e.item.dropoffStop || null, entries: [] });
      groups.get(stopKey).entries.push(e);
    });
    let n = 0;
    return Array.from(groups.entries()).map(([stopKey, g]) => {
      n += 1;
      const where = g.stop?.address ? ` - ${g.stop.address}` : (groups.size > 1 ? ` - Delivery ${n}` : '');
      return {
        key: `DELIVERY:${stopKey}`,
        label: `Load ${loadLabel}${where}`,
        lines: g.entries.map(itemLine)
      };
    });
  }

  // PER LOAD (default) and PERIODIC (one line per load in the period invoice)
  if (loadLevel) {
    const itemList = itemEntries.map(e => e.desc).slice(0, 10).join(', ');
    const more = itemEntries.length > 10 ? ` +${itemEntries.length - 10} more` : '';
    return [{
      key: 'LOAD',
      label: `Load ${loadLabel}`,
      lines: [buildLine({
        desc: `Freight services - Load ${loadLabel}${itemEntries.length ? ` (${itemEntries.length} item${itemEntries.length > 1 ? 's' : ''}: ${itemList}${more})` : ''}`,
        rawAmount: loadLevel.raw,
        mode: loadLevel.mode,
        taxRate
      })]
    }];
  }
  return [{ key: 'LOAD', label: `Load ${loadLabel}`, lines: perItem.map(itemLine) }];
};

const sumLines = (lines) => ({
  subtotal: round2(lines.reduce((s, l) => s + (l.amount || 0), 0)),
  gst: round2(lines.reduce((s, l) => s + (l.gst || 0), 0)),
  total: round2(lines.reduce((s, l) => s + (l.total || 0), 0))
});

// ---------------------------------------------------------------------------
// Context loading
// ---------------------------------------------------------------------------
const loadForInvoicing = (loadId) => prisma.load.findUnique({
  where: { id: loadId },
  include: {
    customer: { select: { id: true, name: true, email: true, billingTerms: true } },
    billedCustomers: { select: { id: true, name: true, email: true, billingTerms: true } },
    items: { include: { dropoffStop: { select: { id: true, address: true } } } },
    // For billing-rule checks only (never select fileUrl: photos are stored as base64)
    deliveryPods: { select: { id: true } },
    documents: { select: { id: true, type: true } }
  }
});

// ---------------------------------------------------------------------------
// Billing-rule readiness (CustomerBillingRule: invoiceTrigger, podRequired,
// customerPoRequired, requireManualApproval/approvalRequired, autoCreateInvoice)
// ---------------------------------------------------------------------------
const APPROVED_BILLING_STATUSES = ['APPROVED', 'INVOICED'];

const loadHasPod = (load) =>
  (load.deliveryPods || []).length > 0 ||
  (load.documents || []).some(d => /POD|PROOF|SIGNATURE|DELIVERY_PHOTO/i.test(String(d.type || '')));

// The customer's PO number is entered as the load reference or in the notes (e.g. "PO-12548", "PO: 4471")
const loadHasPo = (load) => /\bPO\s*[-#:]?\s*[A-Z0-9]/i.test(`${load.loadRef || ''} ${load.notes || ''}`);

/**
 * Is this customer's invoice for this load allowed to be created now?
 * An admin approval (load.billingStatus APPROVED, set from the load's Invoices tab) releases every hold.
 * @returns {{ ready:boolean, approved:boolean, reasons:Array<{code,message}> }}
 */
const evaluateCustomerReadiness = ({ load, rule, custItems }) => {
  const approved = APPROVED_BILLING_STATUSES.includes(load.billingStatus);
  const reasons = [];
  if (!COMPLETED_STATUSES.includes(load.status)) {
    return { ready: false, approved, reasons: [{ code: 'NOT_DELIVERED', message: 'The load has not been delivered yet.' }] };
  }
  const trigger = String(rule?.invoiceTrigger || 'Delivery completed').toLowerCase();

  if (trigger.includes('all items') && custItems.length > 0 && !custItems.every(i => String(i.status || '').toUpperCase() === 'DELIVERED')) {
    reasons.push({ code: 'ITEMS_PENDING', message: 'Invoice trigger is "All items delivered" and not every item is marked delivered.' });
  }
  if ((trigger.includes('pod') || rule?.podRequired) && !loadHasPod(load)) {
    reasons.push({ code: 'MISSING_POD', message: 'Proof of delivery (signature or photo) has not been received.' });
  }
  if (rule?.customerPoRequired && !loadHasPo(load)) {
    reasons.push({ code: 'MISSING_PO', message: 'Customer PO number is required (put it in the load reference or notes, e.g. "PO-12548").' });
  }
  if (trigger.includes('manual') || rule?.requireManualApproval || rule?.approvalRequired) {
    if (!approved) reasons.push({ code: 'PENDING_APPROVAL', message: 'This customer requires manual approval before invoicing.' });
  }
  if (rule && rule.autoCreateInvoice === false && !approved) {
    reasons.push({ code: 'AUTO_CREATE_OFF', message: 'Automatic invoicing is off for this customer.' });
  }
  return { ready: approved || reasons.length === 0, approved, reasons: approved ? [] : reasons };
};

const customerItemsOf = (load, customer, isSingleCustomer) => (isSingleCustomer
  ? (load.items || [])
  : (load.items || []).filter(it => String(it.customerId) === String(customer.id)));

const resolveCustomers = async (load) => {
  const byId = new Map();
  (load.billedCustomers || []).forEach(c => byId.set(c.id, c));
  if (load.customer) byId.set(load.customer.id, load.customer);
  const missingIds = Array.from(new Set((load.items || []).map(i => i.customerId).filter(id => id && !byId.has(id))));
  if (missingIds.length) {
    const extra = await prisma.customer.findMany({
      where: { id: { in: missingIds } },
      select: { id: true, name: true, email: true, billingTerms: true }
    }).catch(() => []);
    extra.forEach(c => byId.set(c.id, c));
  }
  return Array.from(byId.values());
};

const getBillingRule = async (customerId) => {
  const active = await prisma.customerBillingRule.findFirst({
    where: { customerId, isActive: true },
    orderBy: { updatedAt: 'desc' }
  }).catch(() => null);
  if (active) return active;
  return prisma.customerBillingRule.findFirst({ where: { customerId }, orderBy: { updatedAt: 'desc' } }).catch(() => null);
};

const getGstContext = async (customerId) => {
  const profiles = await prisma.customerPricingProfile.findMany({
    where: { customerId },
    select: { id: true, gstTreatment: true }
  }).catch(() => []);
  const profileModes = {};
  profiles.forEach(p => { profileModes[p.id] = gstModeOf(p.gstTreatment); });
  const modes = Array.from(new Set(Object.values(profileModes)));
  // One consistent treatment across the customer's rules -> use it; otherwise default (exclusive)
  const customerGstMode = modes.length === 1 ? modes[0] : 'EXCLUSIVE';
  return { profileModes, customerGstMode };
};

const getTaxRate = async (companyId) => {
  if (!companyId) return DEFAULT_TAX_RATE;
  const company = await prisma.company.findUnique({ where: { id: companyId }, select: { defaultTaxRate: true } }).catch(() => null);
  const r = company?.defaultTaxRate;
  return typeof r === 'number' && r >= 0 ? r : DEFAULT_TAX_RATE;
};

const invoiceKeyTag = (loadId, customerId, groupKey) => `[INVKEY:${loadId}:${customerId}:${groupKey}]`;
const consolLoadTag = (loadId) => `[CONSOL_LOAD:${loadId}]`;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
/**
 * Generates (idempotently) the invoices for a delivered load, for every customer on it.
 * @returns {Promise<Array>} created or already-existing invoices
 */
/**
 * @param {object} opts
 * @param {boolean} opts.force  admin approval: create even when a billing rule would hold the invoice
 */
const generateInvoicesForLoad = async (loadId, { companyId = null, customAmount = null, includePeriodic = true, force = false } = {}) => {
  if (!loadId) return [];
  const load = await loadForInvoicing(loadId).catch(() => null);
  if (!load) return [];
  if (!COMPLETED_STATUSES.includes(load.status)) return [];

  const customers = await resolveCustomers(load);
  if (customers.length === 0) {
    console.warn(`[InvoiceService] Load ${load.loadRef || load.id} has no customer; no invoice created.`);
    return [];
  }

  const taxRateCompany = await getTaxRate(companyId || load.companyId);
  const isSingleCustomer = customers.length === 1;
  const results = [];
  let blockedCount = 0;

  for (const customer of customers) {
    // Legacy invoices (created before this service) for this load+customer: never duplicate them.
    const legacy = await prisma.customerInvoice.findFirst({
      where: {
        loadId: load.id,
        customerId: customer.id,
        AND: [
          { OR: [{ notes: null }, { NOT: { notes: { contains: '[INVKEY:' } } }] },
          { OR: [{ notes: null }, { NOT: { notes: { contains: '[PERIOD:' } } }] }
        ]
      }
    }).catch(() => null);
    if (legacy) {
      results.push(legacy);
      continue;
    }

    const rule = await getBillingRule(customer.id);

    // Billing rules decide WHEN an invoice may be created (POD, PO, approval, trigger)
    if (!force) {
      const readiness = evaluateCustomerReadiness({ load, rule, custItems: customerItemsOf(load, customer, isSingleCustomer) });
      if (!readiness.ready) { blockedCount++; continue; }
    }
    // Client flow: invoices are sent to the customer once the load is done. A billed invoice is SENT
    // (visible in the customer portal) unless the customer's billing rule explicitly turns
    // "Auto send invoice" OFF, in which case it stays DRAFT for the company to review and send.
    // (No rule -> SENT, same as the schema default autoSendInvoice=true.)
    const newInvoiceStatus = autoSendFor(rule) ? 'SENT' : 'DRAFT';

    const grouping = normalizeGrouping(rule?.invoiceGrouping);
    const { profileModes, customerGstMode } = await getGstContext(customer.id);
    const taxRate = customerGstMode === 'FREE' ? 0 : taxRateCompany;

    const pricing = priceCustomerOnLoad({ load, customer, isSingleCustomer, customerGstMode, profileModes, customAmount });
    const groups = buildGroups({ load, pricing, grouping, taxRate });
    const dueDate = computeDueDate(rule?.paymentTerms, customer.billingTerms);

    if (grouping.kind === 'PERIODIC') {
      if (!includePeriodic) continue;
      const inv = await appendToPeriodInvoice({ load, customer, grouping, groups, taxRate, dueDate });
      if (inv) results.push(inv);
      continue;
    }

    for (const group of groups) {
      const keyTag = invoiceKeyTag(load.id, customer.id, group.key);
      const existing = await prisma.customerInvoice.findFirst({
        where: { loadId: load.id, customerId: customer.id, notes: { contains: keyTag } }
      }).catch(() => null);
      if (existing) { results.push(existing); continue; }

      const totals = sumLines(group.lines);
      // A $0 "price missing" invoice is never issued to the customer automatically
      const status = group.missing ? 'DRAFT' : newInvoiceStatus;
      const noteParts = [
        `Auto-generated ${status === 'SENT' ? 'invoice (auto-sent)' : 'draft'} for ${customer.name} - ${group.label}.`,
        `Grouping: ${rule?.invoiceGrouping || 'Per load'}. Price source: ${pricing.source}.`,
        `Subtotal $${totals.subtotal.toFixed(2)} + GST $${totals.gst.toFixed(2)} = $${totals.total.toFixed(2)}.`,
        group.missing ? '[PRICE_MISSING] Set the rate on the load, then regenerate this invoice.' : null,
        keyTag
      ].filter(Boolean);

      const invoice = await prisma.customerInvoice.create({
        data: {
          id: crypto.randomUUID(),
          invoiceNumber: await generateInvoiceNumber(),
          customerId: customer.id,
          loadId: load.id,
          amount: totals.total,
          appliedTaxRate: taxRate,
          items: group.lines,
          type: 'Freight',
          status,
          dueDate,
          notes: noteParts.join('\n')
        },
        include: { customer: { select: { id: true, name: true, email: true } } }
      });
      results.push(invoice);
    }
  }

  // Keep the load's billing status in step: on hold for at least one customer, or fully invoiced
  const nextBillingStatus = blockedCount > 0
    ? (load.billingStatus === 'APPROVED' ? 'APPROVED' : 'BILLING_BLOCKED')
    : (results.length > 0 ? 'INVOICED' : null);
  if (nextBillingStatus && nextBillingStatus !== load.billingStatus) {
    await prisma.load.update({ where: { id: load.id }, data: { billingStatus: nextBillingStatus } }).catch(() => null);
  }

  return results;
};

/**
 * Per-customer billing readiness for a load (powers the load's Invoices tab and PricingService).
 * billingStatus: NOT_READY | READY_TO_INVOICE | BILLING_BLOCKED | APPROVED | INVOICED
 */
const getBillingReadiness = async (loadId) => {
  const load = await loadForInvoicing(loadId).catch(() => null);
  if (!load) return null;
  const customers = await resolveCustomers(load);
  const isSingleCustomer = customers.length <= 1;
  const invoices = await prisma.customerInvoice.findMany({
    where: { OR: [{ loadId: load.id }, { notes: { contains: consolLoadTag(load.id) } }] },
    select: { id: true, customerId: true, invoiceNumber: true, status: true, amount: true }
  }).catch(() => []);

  const perCustomer = [];
  for (const customer of customers) {
    const rule = await getBillingRule(customer.id);
    const readiness = evaluateCustomerReadiness({ load, rule, custItems: customerItemsOf(load, customer, isSingleCustomer) });
    const custInvoices = invoices.filter(i => i.customerId === customer.id);
    perCustomer.push({
      customerId: customer.id,
      customerName: customer.name,
      invoiced: custInvoices.length > 0,
      invoices: custInvoices,
      ready: readiness.ready,
      reasons: custInvoices.length > 0 ? [] : readiness.reasons,
      rule: rule ? {
        invoiceTrigger: rule.invoiceTrigger || 'Delivery completed',
        invoiceGrouping: rule.invoiceGrouping || 'Per load',
        podRequired: !!rule.podRequired,
        customerPoRequired: !!rule.customerPoRequired,
        manualApproval: !!(rule.requireManualApproval || rule.approvalRequired),
        autoCreateInvoice: rule.autoCreateInvoice !== false,
        autoSendInvoice: !!rule.autoSendInvoice
      } : null
    });
  }

  let billingStatus;
  if (!COMPLETED_STATUSES.includes(load.status)) billingStatus = 'NOT_READY';
  else if (perCustomer.length > 0 && perCustomer.every(c => c.invoiced)) billingStatus = 'INVOICED';
  else if (perCustomer.some(c => !c.invoiced && !c.ready)) billingStatus = load.billingStatus === 'APPROVED' ? 'APPROVED' : 'BILLING_BLOCKED';
  else billingStatus = 'READY_TO_INVOICE';

  return {
    loadId: load.id,
    loadRef: load.loadRef,
    loadStatus: load.status,
    billingStatus,
    approved: APPROVED_BILLING_STATUSES.includes(load.billingStatus),
    customers: perCustomer
  };
};

/** Admin releases every billing hold on a delivered load and creates the invoices now. */
const approveAndInvoiceLoad = async (loadId, { companyId = null } = {}) => {
  const load = await prisma.load.findUnique({ where: { id: loadId }, select: { id: true, status: true, billingStatus: true } });
  if (!load) throw { status: 404, message: 'Load not found' };
  if (!COMPLETED_STATUSES.includes(load.status)) throw { status: 400, message: 'Only delivered loads can be approved for invoicing.' };
  if (load.billingStatus !== 'INVOICED') {
    await prisma.load.update({ where: { id: loadId }, data: { billingStatus: 'APPROVED' } });
  }
  const invoices = await generateInvoicesForLoad(loadId, { companyId, force: true });
  return { invoices, readiness: await getBillingReadiness(loadId) };
};

/** Daily/Weekly/Fortnightly/Monthly: add this load to the customer's open DRAFT invoice for the period. */
const appendToPeriodInvoice = async ({ load, customer, grouping, groups, taxRate, dueDate }) => {
  const loadTag = consolLoadTag(load.id);
  const already = await prisma.customerInvoice.findFirst({
    where: { customerId: customer.id, notes: { contains: loadTag } }
  }).catch(() => null);
  if (already) return already;

  const periodTag = `[PERIOD:${grouping.period}:${periodKeyFor(grouping.period)}]`;
  const lines = groups.flatMap(g => g.lines);

  const open = await prisma.customerInvoice.findFirst({
    where: { customerId: customer.id, status: 'DRAFT', notes: { contains: periodTag } },
    orderBy: { createdAt: 'desc' }
  }).catch(() => null);

  if (open) {
    const existingLines = Array.isArray(open.items) ? open.items : [];
    const allLines = [...existingLines, ...lines];
    const totals = sumLines(allLines);
    return prisma.customerInvoice.update({
      where: { id: open.id },
      data: {
        items: allLines,
        amount: totals.total,
        notes: `${open.notes || ''}\n${loadTag}`
      },
      include: { customer: { select: { id: true, name: true, email: true } } }
    });
  }

  const totals = sumLines(lines);
  const label = grouping.period.charAt(0).toUpperCase() + grouping.period.slice(1);
  return prisma.customerInvoice.create({
    data: {
      id: crypto.randomUUID(),
      invoiceNumber: await generateInvoiceNumber(),
      customerId: customer.id,
      loadId: load.id,
      amount: totals.total,
      appliedTaxRate: taxRate,
      items: lines,
      type: 'Freight',
      status: 'DRAFT',
      dueDate,
      notes: [`${label} consolidated invoice for ${customer.name} (period starting ${periodKeyFor(grouping.period)}). Each delivered load is added as a line.`, periodTag, loadTag].join('\n')
    },
    include: { customer: { select: { id: true, name: true, email: true } } }
  });
};

/**
 * Recalculates a load's auto-generated invoices after its price changed.
 * Only when ALL of the load's invoices are still DRAFT and none is a shared period invoice;
 * sent/paid invoices are never touched.
 */
const regenerateDraftInvoicesForLoad = async (loadId, { companyId = null, customAmount = null } = {}) => {
  const invoices = await prisma.customerInvoice.findMany({ where: { loadId }, select: { id: true, status: true, notes: true } }).catch(() => []);
  if (invoices.some(inv => inv.status !== 'DRAFT' || String(inv.notes || '').includes('[PERIOD:'))) {
    return { regenerated: false, reason: 'Load has sent/paid or period invoices; not changed.' };
  }
  if (invoices.length) {
    await prisma.customerInvoice.deleteMany({ where: { id: { in: invoices.map(i => i.id) }, status: 'DRAFT' } });
  }
  const created = await generateInvoicesForLoad(loadId, { companyId, customAmount });
  return { regenerated: true, invoices: created };
};

/**
 * Catch-up for periodic customers: adds delivered loads not yet on any invoice to their period invoice.
 */
const generateConsolidatedInvoices = async (companyId) => {
  const rules = await prisma.customerBillingRule.findMany({
    where: {
      ...(companyId ? { customer: { companyId } } : {}),
      invoiceGrouping: { in: ['Daily', 'Weekly', 'Fortnightly', 'Monthly', 'daily', 'weekly', 'fortnightly', 'monthly'] }
    },
    select: { customerId: true }
  }).catch(() => []);

  const touched = new Map();
  for (const { customerId } of rules) {
    const loads = await prisma.load.findMany({
      where: {
        ...(companyId ? { companyId } : {}),
        status: { in: COMPLETED_STATUSES },
        OR: [
          { customerId },
          { billedCustomers: { some: { id: customerId } } },
          { items: { some: { customerId } } }
        ]
      },
      select: { id: true }
    }).catch(() => []);

    for (const l of loads) {
      const invs = await generateInvoicesForLoad(l.id, { companyId });
      invs.filter(inv => inv && inv.customerId === customerId).forEach(inv => touched.set(inv.id, inv));
    }
  }
  return Array.from(touched.values());
};

module.exports = {
  generateInvoicesForLoad,
  regenerateDraftInvoicesForLoad,
  generateConsolidatedInvoices,
  getBillingReadiness,
  approveAndInvoiceLoad,
  // exported for tests
  _internal: { autoSendFor, buildLine, splitEvenly, computeDueDate, normalizeGrouping, gstModeOf, periodKeyFor, priceCustomerOnLoad, buildGroups, sumLines, evaluateCustomerReadiness, loadHasPod, loadHasPo }
};
