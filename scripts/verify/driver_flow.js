const http = require('http');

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

async function run() {
  const ts = Date.now();
  console.log('--- driver_flow.js verification ---');

  // 1. Login as Company Admin
  const adminLogin = await req('POST', '/auth/login', {
    email: 'company-admin@hero.com',
    password: '123456'
  });
  if (!adminLogin.ok || !adminLogin.data?.data?.accessToken) {
    throw new Error(`Admin login failed: ${adminLogin.status} ${JSON.stringify(adminLogin.data)}`);
  }
  const adminToken = adminLogin.data.data.accessToken;
  console.log('1. Admin login: PASS');

  // 2. Create driver WITHOUT password
  const driverEmail = `verify.driver.${ts}@herologistics.test`;
  const createDrv = await req('POST', '/drivers', {
    firstName: 'Verify',
    lastName: `Driver${ts % 10000}`,
    email: driverEmail,
    phone: '+61400000999',
    driverCode: `VD-${ts % 100000}`,
    licenceType: 'HC',
    licenseClass: 'HC',
    licenceNumber: `LIC${ts % 1000000}`,
    licenseExpiry: '2028-12-31'
  }, adminToken);

  if (!createDrv.ok) {
    throw new Error(`Create driver failed: ${createDrv.status} ${JSON.stringify(createDrv.data)}`);
  }
  const createdDriver = createDrv.data?.data;
  const tempPassword = createdDriver?.temporaryPassword;
  if (!tempPassword || tempPassword === '123456') {
    throw new Error(`Expected secure temporaryPassword (not '123456'), got: ${tempPassword}`);
  }
  console.log(`2. Driver created without password -> temporaryPassword returned (${tempPassword.length} chars, not '123456'): PASS`);

  // 3. Log in with temporaryPassword
  const drvLogin = await req('POST', '/auth/login', {
    email: driverEmail,
    password: tempPassword
  });
  if (!drvLogin.ok || !drvLogin.data?.data?.accessToken) {
    throw new Error(`Driver login with temp password failed: ${drvLogin.status} ${JSON.stringify(drvLogin.data)}`);
  }
  const drvToken = drvLogin.data.data.accessToken;
  console.log('3. Driver login with temporaryPassword: PASS');

  // 4. Submit pre-start checklist as driver
  const chkRes = await req('POST', '/driver-portal/checklists', {
    vehicleRef: 'TRK-VERIFY-01',
    notes: 'Automated verify checklist',
    items: [
      { id: 1, label: 'Brakes (service & park brake)', status: 'pass' },
      { id: 2, label: 'Tyres – condition & pressure', status: 'pass' }
    ]
  }, drvToken);
  if (!chkRes.ok) {
    throw new Error(`Driver checklist submit failed: ${chkRes.status} ${JSON.stringify(chkRes.data)}`);
  }
  console.log('4. Driver checklist submit: PASS');

  // 5. Admin GET /company-admin/safety-checklists?driverId=...
  const adminChkRes = await req('GET', `/company-admin/safety-checklists?driverId=${encodeURIComponent(createdDriver.id)}`, null, adminToken);
  if (!adminChkRes.ok) {
    throw new Error(`Admin safety-checklists GET failed: ${adminChkRes.status} ${JSON.stringify(adminChkRes.data)}`);
  }
  const returnedChecklists = adminChkRes.data?.data?.checklists || [];
  const allMatchDriver = returnedChecklists.length > 0 && returnedChecklists.every(c => c.driverId === createdDriver.id);
  if (!allMatchDriver) {
    throw new Error(`Expected checklists filtered to driverId=${createdDriver.id}, got count=${returnedChecklists.length}`);
  }
  console.log(`5. Admin GET /company-admin/safety-checklists?driverId=... returned ${returnedChecklists.length} checklist(s) for driver: PASS`);

  // 6. Create a load assigned to this driver and confirm delivery via driver-portal endpoint
  const custRes = await req('GET', '/customers?pageSize=5', null, adminToken);
  const custList = custRes.data?.data?.customers || custRes.data?.data || [];
  const customerId = Array.isArray(custList) && custList[0]?.id ? custList[0].id : null;
  const createLoadRes = await req('POST', '/company-admin/loads', {
    loadRef: `LD-VFY-${ts % 100000}`,
    customerId,
    driverId: createdDriver.id,
    status: 'DISPATCHED',
    pickupLocation: 'Sydney Depot',
    deliveryLocation: 'Melbourne Depot',
    totalPrice: 1500
  }, adminToken);
  if (!createLoadRes.ok || !createLoadRes.data?.data?.id) {
    throw new Error(`Create load failed: ${createLoadRes.status} ${JSON.stringify(createLoadRes.data)}`);
  }
  const loadId = createLoadRes.data.data.id;

  const confirmRes = await req('POST', '/driver-portal/delivery-pod/confirm-delivery', {
    loadId,
    mode: 'normal',
    notes: 'Delivered via driver_flow.js',
    signature: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40"><text x="5" y="20">Signed</text></svg>',
    signatureName: 'Verify Receiver',
    photos: ['https://example.com/pod.jpg']
  }, drvToken);
  if (!confirmRes.ok) {
    throw new Error(`Driver confirm-delivery failed: ${confirmRes.status} ${JSON.stringify(confirmRes.data)}`);
  }
  console.log(`6. Driver confirm-delivery via /driver-portal/delivery-pod/confirm-delivery (loadId=${loadId}): PASS`);
  console.log('ALL DRIVER FLOW CHECKS PASSED');
}

run().catch(err => {
  console.error('FAIL:', err.message, err.cause || '');
  process.exit(1);
});
