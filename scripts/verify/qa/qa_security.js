const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {
  API_BASE,
  dataOf,
  expectStatus,
  login,
  record,
  readState,
  request,
  saveState
} = require('./qa_helpers');

let tests = 0;
let failures = 0;

function test(name, passed, status, reason = '') {
  tests++;
  if (!expectStatus(name, { status, body: { message: reason } }, passed ? status : -1, reason)) failures++;
}

function assert(name, passed, status, reason = '') {
  tests++;
  const ok = Boolean(passed);
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name} — HTTP ${status}${reason ? ` — ${reason}` : ''}`);
  if (!ok) failures++;
}

async function findUploadImage() {
  const uploadDirectory = path.resolve(__dirname, '../../../public/uploads');
  const entries = await fs.readdir(uploadDirectory, { withFileTypes: true });
  const image = entries.find(entry =>
    entry.isFile() && /\.(png|jpe?g|webp|gif)$/i.test(entry.name)
  );
  return image?.name || null;
}

async function main() {
  const demo = await request('POST', '/auth/ensure-demo', { body: {} });
  test('Demo seeding endpoint is 404 while disabled', demo.status === 404, demo.status);

  const evilCors = await request('GET', '/auth/me', { origin: 'https://evil.example' });
  assert(
    'CORS rejects https://evil.example',
    !evilCors.headers.get('access-control-allow-origin'),
    evilCors.status,
    `allow-origin=${evilCors.headers.get('access-control-allow-origin') || 'absent'}`
  );
  const localCors = await request('GET', '/auth/me', { origin: 'http://localhost:5173' });
  assert(
    'CORS allows localhost:5173 in development',
    localCors.headers.get('access-control-allow-origin') === 'http://localhost:5173',
    localCors.status,
    `allow-origin=${localCors.headers.get('access-control-allow-origin') || 'absent'}`
  );

  const state = await readState();
  for (const [label, route] of [
    ['drivers', '/drivers'],
    ['company-admin loads', '/company-admin/loads'],
    ['customer invoices', '/customer-invoices']
  ]) {
    const response = await request('GET', route);
    test(`Unauthenticated ${label} request is rejected`, response.status === 401, response.status);
  }

  const driverLogin = await login(state.alpha.driverEmail, state.alpha.driverTempPassword, '198.51.100.12');
  assert('Get Alpha driver token for role checks', driverLogin.response.status === 200 && Boolean(driverLogin.token), driverLogin.response.status);
  if (driverLogin.token) {
    const createLoad = await request('POST', '/company-admin/loads', {
      token: driverLogin.token,
      ip: '198.51.100.12',
      body: {
        loadRef: `QA-SECURITY-DENIED-${state.runId}`,
        type: 'General Freight',
        status: 'PLANNED',
        notes: `QA-Driver unauthorized create ${state.runId}`
      }
    });
    test('Driver cannot create a company-admin load', createLoad.status === 403, createLoad.status);
    if (createLoad.status >= 200 && createLoad.status < 300 && dataOf(createLoad)?.id) {
      record(state, 'Alpha', 'unexpected-driver-created-load', dataOf(createLoad).loadRef, dataOf(createLoad));
      await saveState(state);
    }

    const updateLoad = await request('PUT', `/company-admin/loads/${state.alpha.loadId}`, {
      token: driverLogin.token,
      ip: '198.51.100.12',
      body: { notes: `QA-Driver unauthorized update ${state.runId}` }
    });
    test('Driver cannot update an Alpha load', updateLoad.status === 403, updateLoad.status);
    if (updateLoad.status >= 200 && updateLoad.status < 300) {
      state.alpha.unauthorizedDriverUpdateStatus = updateLoad.status;
      await saveState(state);
    }

    const guaranteedMissingDriverId = crypto.randomUUID();
    const deleteDriver = await request('DELETE', `/company-admin/drivers/${guaranteedMissingDriverId}`, {
      token: driverLogin.token,
      ip: '198.51.100.12'
    });
    test(
      'Driver cannot delete a guaranteed-nonexistent driver record',
      deleteDriver.status === 403,
      deleteDriver.status,
      'The DELETE probe used a fresh random UUID that does not identify a database record'
    );
  }

  const wrongPasswordIp = '198.51.100.99';
  const wrongPasswordEmail = state.alpha.adminEmail;
  for (let attempt = 1; attempt <= 11; attempt++) {
    const response = await request('POST', '/auth/login', {
      ip: wrongPasswordIp,
      body: { email: wrongPasswordEmail, password: `QA-Wrong-Password-${attempt}` }
    });
    if (attempt === 11) {
      test('11th quick wrong-password login is rate-limited with HTTP 429', response.status === 429, response.status);
    } else {
      assert(`Wrong-password login ${attempt}/10 remains authentication failure`, response.status === 401, response.status);
    }
  }

  let imageName = process.env.QA_UPLOAD_IMAGE || null;
  if (!imageName) imageName = await findUploadImage();
  if (!imageName) {
    assert('An existing upload image responds with cross-origin headers', false, 0, 'No image file found in public/uploads');
  } else {
    const imagePath = imageName.split(/[\\/]/).map(encodeURIComponent).join('/');
    const imageUrl = new URL(`/uploads/${imagePath}`, API_BASE);
    const imageResponse = await fetch(imageUrl);
    const corp = imageResponse.headers.get('cross-origin-resource-policy');
    assert(
      'Existing /uploads image returns 200 with cross-origin-friendly CORP',
      imageResponse.status === 200 && corp === 'cross-origin',
      imageResponse.status,
      `file=${imageName}, CORP=${corp || 'absent'}`
    );
  }

  console.log(`SECURITY_TESTS=${tests} FAILURES=${failures}`);
  if (failures) process.exitCode = 1;
}

main().catch(error => {
  console.error(`[FAIL] QA security checks stopped — ${error.message}`);
  process.exitCode = 1;
});
