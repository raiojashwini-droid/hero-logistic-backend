const BASE_URL = 'http://localhost:5000/api/v1';

async function req(method, path, body = null, token = null) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { status: res.status, ok: res.ok, data: json };
}

async function login(email, password) {
  const res = await req('POST', '/auth/login', { email, password });
  if (!res.ok || !res.data?.data?.accessToken) {
    throw new Error(`Login failed for ${email}: ${res.status} ${JSON.stringify(res.data)}`);
  }
  return res.data.data.accessToken;
}

async function run() {
  const ts = Date.now();
  console.log('--- portals.js verification ---');

  // 1. Customer portal: message dispatch
  const custToken = await login('customer@hero.com', '123456');
  const msgRes = await req('POST', '/messages', {
    content: `Customer inquiry from portals.js (${ts})`,
    recipient: 'Dispatch Team',
    recipientRole: 'DISPATCHER',
    subject: 'Booking Request Inquiry: Sydney'
  }, custToken);
  if (!msgRes.ok) {
    throw new Error(`Customer POST /messages failed: ${msgRes.status} ${JSON.stringify(msgRes.data)}`);
  }
  console.log(`1. Customer POST /messages -> ${msgRes.status}: PASS`);

  // 2. Warehouse portal: safety checklist
  const whToken = await login('warehouse@hero.com', '123456');
  const chkRes = await req('POST', '/warehouse-portal/safety-checklists', {
    items: [
      { id: 'f1', status: 'PASS' },
      { id: 'f2', status: 'PASS' }
    ],
    notes: `Warehouse pre-shift check (${ts})`,
    isDraft: false,
    type: 'WAREHOUSE_PRE_SHIFT'
  }, whToken);
  if (!chkRes.ok) {
    throw new Error(`Warehouse POST /warehouse-portal/safety-checklists failed: ${chkRes.status} ${JSON.stringify(chkRes.data)}`);
  }
  console.log(`2. Warehouse POST /warehouse-portal/safety-checklists -> ${chkRes.status}: PASS`);

  // 3. Company Admin: add warehouse stock
  const adminToken = await login('company-admin@hero.com', '123456');
  const stockRes = await req('POST', '/company-admin/warehouse-inventory', {
    description: `Verify Pallet Rack ${ts % 10000}`,
    sku: `SKU-VFY-${ts % 100000}`,
    quantity: 12,
    unit: 'EA',
    category: 'General',
    zone: 'Zone A / Rack 1',
    unitPrice: 45.5,
    minQuantity: 2
  }, adminToken);
  if (!stockRes.ok) {
    throw new Error(`Admin POST /company-admin/warehouse-inventory failed: ${stockRes.status} ${JSON.stringify(stockRes.data)}`);
  }
  console.log(`3. Company Admin POST /company-admin/warehouse-inventory -> ${stockRes.status}: PASS`);
  console.log('ALL PORTAL CHECKS PASSED');
}

run().catch(err => {
  console.error('FAIL:', err.message);
  process.exit(1);
});
