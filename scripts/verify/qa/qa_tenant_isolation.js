const crypto = require('node:crypto');
const {
  dataOf,
  listOf,
  login,
  record,
  request,
  readState,
  saveState
} = require('./qa_helpers');

const suffix = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14) + crypto.randomBytes(2).toString('hex');
let tests = 0;
let failures = 0;
let state;

function assert(name, passed, status, reason = '') {
  tests++;
  const ok = Boolean(passed);
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name} — HTTP ${status}${reason ? ` — ${reason}` : ''}`);
  if (!ok) failures++;
}

async function main() {
  state = await readState();
  const alphaAdmin = await login(state.alpha.adminEmail, state.alpha.adminPassword, '198.51.100.11');
  assert('Alpha admin login for tenant checks', alphaAdmin.response.status === 200 && Boolean(alphaAdmin.token), alphaAdmin.response.status);
  if (!alphaAdmin.token) throw new Error('Alpha admin login failed; cannot run isolation checks');

  const superAdmin = await login(
    process.env.QA_SUPER_ADMIN_EMAIL || 'super-admin@hero.com',
    process.env.QA_SUPER_ADMIN_PASSWORD || '123456',
    '198.51.100.10'
  );
  assert('Super Admin login for Beta setup', superAdmin.response.status === 200 && Boolean(superAdmin.token), superAdmin.response.status);
  if (!superAdmin.token) throw new Error('Super Admin login failed; cannot create Beta company');

  const betaName = `QA-Beta Logistics ${suffix}`;
  const betaAdminEmail = `qa-beta-admin-${suffix.toLowerCase()}@example.test`;
  const betaAdminPassword = `QA-Beta-Admin-${suffix}`;
  const betaCompanyResponse = await request('POST', '/companies', {
    token: superAdmin.token,
    ip: '198.51.100.10',
    body: {
      name: betaName,
      adminEmail: betaAdminEmail,
      adminPassword: betaAdminPassword,
      status: 'ACTIVE'
    }
  });
  const betaCompany = dataOf(betaCompanyResponse);
  assert('Create Beta company and admin', betaCompanyResponse.status === 201 && Boolean(betaCompany?.id), betaCompanyResponse.status);
  if (!betaCompany?.id) throw new Error('Beta company creation failed');
  state.beta.companyId = betaCompany.id;
  state.beta.companyName = betaName;
  state.beta.adminEmail = betaAdminEmail;
  state.beta.adminPassword = betaAdminPassword;
  record(state, 'Beta', 'company', betaName, betaCompany);
  const betaAdminUser = betaCompany.users?.find(user => user.email === betaAdminEmail);
  if (betaAdminUser) {
    state.beta.adminUserId = betaAdminUser.id;
    record(state, 'Beta', 'admin-user', betaAdminUser.name, betaAdminUser);
  }

  const betaAdmin = await login(betaAdminEmail, betaAdminPassword, '198.51.100.14');
  assert('Beta admin login', betaAdmin.response.status === 200 && Boolean(betaAdmin.token), betaAdmin.response.status);
  if (!betaAdmin.token) throw new Error('Beta admin login failed');
  state.beta.adminUserId = betaAdmin.user?.id || state.beta.adminUserId;

  const betaCustomerName = `QA-Beta Customer ${suffix}`;
  const betaCustomerEmail = `qa-beta-customer-${suffix.toLowerCase()}@example.test`;
  const betaCustomerResponse = await request('POST', '/customers', {
    token: betaAdmin.token,
    ip: '198.51.100.14',
    body: {
      name: betaCustomerName,
      email: betaCustomerEmail,
      contactName: `QA-Beta Contact ${suffix}`,
      type: 'CORPORATE',
      status: 'ACTIVE'
    }
  });
  const betaCustomer = dataOf(betaCustomerResponse);
  assert('Create Beta customer', betaCustomerResponse.status === 201 && Boolean(betaCustomer?.id), betaCustomerResponse.status);
  if (betaCustomer?.id) {
    state.beta.customerId = betaCustomer.id;
    record(state, 'Beta', 'customer', betaCustomerName, betaCustomer);
  }

  const betaVehicleRego = `QA-BETA-TRUCK-${suffix}`;
  const betaVehicleResponse = await request('POST', '/company-admin/vehicles', {
    token: betaAdmin.token,
    ip: '198.51.100.14',
    body: {
      rego: betaVehicleRego,
      plate: betaVehicleRego,
      vin: `QA-BETA-VIN-${suffix}`,
      make: 'QA-Transport',
      model: `QA-Beta-Model-${suffix}`,
      year: 2026,
      category: 'TRUCK',
      status: 'IDLE'
    }
  });
  const betaVehicle = dataOf(betaVehicleResponse);
  assert('Create Beta truck', betaVehicleResponse.status === 201 && Boolean(betaVehicle?.id), betaVehicleResponse.status);
  if (betaVehicle?.id) {
    state.beta.truckId = betaVehicle.id;
    record(state, 'Beta', 'truck', betaVehicleRego, betaVehicle);
  }

  const betaDriverEmail = `qa-beta-driver-${suffix.toLowerCase()}@example.test`;
  const betaDriverResponse = await request('POST', '/company-admin/drivers', {
    token: betaAdmin.token,
    ip: '198.51.100.14',
    body: {
      firstName: `QA-Beta-${suffix}`,
      lastName: 'Driver',
      email: betaDriverEmail,
      driverCode: `QA-BETA-DRV-${suffix}`,
      licenseType: 'HC',
      licenseNumber: `QA-BETA-LIC-${suffix}`,
      licenseExpiry: '2032-12-31',
      payType: 'Flat',
      payRate: 1500
    }
  });
  const betaDriver = dataOf(betaDriverResponse);
  assert(
    'Create Beta driver with non-default temporary password',
    betaDriverResponse.status === 201 && Boolean(betaDriver?.id) && Boolean(betaDriver?.temporaryPassword) && betaDriver.temporaryPassword !== '123456',
    betaDriverResponse.status
  );
  if (betaDriver?.id) {
    state.beta.driverId = betaDriver.id;
    state.beta.driverUserId = betaDriver.userId;
    state.beta.driverEmail = betaDriverEmail;
    state.beta.driverTempPassword = betaDriver.temporaryPassword;
    record(state, 'Beta', 'driver', `QA-Beta Driver ${suffix}`, betaDriver);
  }
  await saveState(state);

  const alphaIds = new Set([
    state.alpha.companyId,
    state.alpha.adminUserId,
    state.alpha.branchId,
    state.alpha.customerId,
    state.alpha.truckId,
    state.alpha.trailerId,
    state.alpha.driverId,
    state.alpha.loadId,
    state.alpha.invoiceId
  ].filter(Boolean));
  const listChecks = [
    ['loads', '/company-admin/loads'],
    ['drivers', '/company-admin/drivers'],
    ['customers', '/customers'],
    ['vehicles', '/vehicles'],
    ['invoices', '/customer-invoices']
  ];
  for (const [label, route] of listChecks) {
    const response = await request('GET', route, { token: betaAdmin.token, ip: '198.51.100.14' });
    const rows = listOf(response);
    const leaked = rows.filter(row => alphaIds.has(row.id) || alphaIds.has(row.companyId) || alphaIds.has(row.customerId) || alphaIds.has(row.driverId) || alphaIds.has(row.truckId));
    assert(`Beta ${label} list contains no Alpha records`, response.status === 200 && leaked.length === 0, response.status, `rows=${rows.length}, alpha references=${leaked.length}`);
  }

  const alphaLoadResponse = await request('GET', `/company-admin/loads/${state.alpha.loadId}`, {
    token: betaAdmin.token,
    ip: '198.51.100.14'
  });
  assert('Beta admin cannot GET Alpha load', [403, 404].includes(alphaLoadResponse.status), alphaLoadResponse.status);

  const alphaDriverResponse = await request('GET', `/drivers/${state.alpha.driverId}`, {
    token: betaAdmin.token,
    ip: '198.51.100.14'
  });
  assert('Beta admin cannot GET Alpha driver', [403, 404].includes(alphaDriverResponse.status), alphaDriverResponse.status);

  const crossTenantLoadRef = `QA-BETA-CROSS-LOAD-${suffix}`;
  const crossTenantLoad = await request('POST', '/company-admin/loads', {
    token: betaAdmin.token,
    ip: '198.51.100.14',
    body: {
      loadRef: crossTenantLoadRef,
      type: 'General Freight',
      status: 'PLANNED',
      companyId: state.beta.companyId,
      customerId: state.alpha.customerId,
      driverId: state.alpha.driverId,
      truckId: state.alpha.truckId,
      notes: `QA-Beta cross-tenant relation probe ${suffix}`,
      stops: [
        { type: 'PICKUP', sequenceIndex: 0, address: `QA-Beta Probe Pickup ${suffix}` },
        { type: 'DELIVERY', sequenceIndex: 1, address: `QA-Beta Probe Delivery ${suffix}` }
      ],
      items: [{ stockRef: `QA-BETA-PROBE-${suffix}`, description: `QA-Beta Probe Item ${suffix}`, quantity: 1 }]
    }
  });
  assert('Beta load using Alpha references is rejected', [400, 403].includes(crossTenantLoad.status), crossTenantLoad.status);
  if (crossTenantLoad.status >= 200 && crossTenantLoad.status < 300 && dataOf(crossTenantLoad)?.id) {
    state.beta.unexpectedCrossTenantLoadId = dataOf(crossTenantLoad).id;
    record(state, 'Beta', 'unexpected-cross-tenant-load', crossTenantLoadRef, dataOf(crossTenantLoad));
  }

  const updateAlphaLoad = await request('PUT', `/company-admin/loads/${state.alpha.loadId}`, {
    token: betaAdmin.token,
    ip: '198.51.100.14',
    body: { notes: `QA-Beta unauthorized update probe ${suffix}` }
  });
  assert('Beta admin cannot PUT Alpha load', [403, 404].includes(updateAlphaLoad.status), updateAlphaLoad.status);

  const betaDriverLogin = betaDriver?.temporaryPassword
    ? await login(betaDriverEmail, betaDriver.temporaryPassword, '198.51.100.15')
    : { response: { status: 0 }, token: null };
  assert('Beta driver login', betaDriverLogin.response.status === 200 && Boolean(betaDriverLogin.token), betaDriverLogin.response.status);
  if (betaDriverLogin.token) {
    const betaJobs = await request('GET', '/driver-portal/jobs', {
      token: betaDriverLogin.token,
      ip: '198.51.100.15'
    });
    const jobs = listOf(betaJobs);
    assert(
      'Beta driver jobs do not include Alpha load',
      betaJobs.status === 200 && !jobs.some(job => job.dbId === state.alpha.loadId || job.reference === state.alpha.loadRef),
      betaJobs.status,
      `jobs=${jobs.length}`
    );
  }

  const prismaPath = require('node:path').resolve(__dirname, '../../../src/utils/prismaClient.js');
  const prisma = require(prismaPath);
  const betaUserCountBefore = await prisma.user.count({ where: { email: betaDriverEmail } });
  const crossDriverEmailResponse = await request('POST', '/company-admin/drivers', {
    token: alphaAdmin.token,
    ip: '198.51.100.11',
    body: {
      firstName: `QA-Alpha-Linked-${suffix}`,
      lastName: 'Driver',
      email: betaDriverEmail,
      driverCode: `QA-ALPHA-BETA-LINK-${suffix}`,
      licenseNumber: `QA-CROSS-LIC-${suffix}`,
      payType: 'Flat',
      payRate: 1500
    }
  });
  const betaUserCountAfter = await prisma.user.count({ where: { email: betaDriverEmail } });
  assert('Alpha cannot create a driver using Beta user email', crossDriverEmailResponse.status === 409, crossDriverEmailResponse.status);
  assert('Cross-tenant duplicate did not create an extra User', betaUserCountBefore === 1 && betaUserCountAfter === 1, crossDriverEmailResponse.status, `users before=${betaUserCountBefore}, after=${betaUserCountAfter}`);
  if (crossDriverEmailResponse.status >= 200 && crossDriverEmailResponse.status < 300 && dataOf(crossDriverEmailResponse)?.id) {
    record(state, 'Alpha', 'unexpected-cross-tenant-driver', `QA-Alpha Beta-linked Driver ${suffix}`, dataOf(crossDriverEmailResponse));
  }
  await prisma.$disconnect();

  state.testSummary = { ...(state.testSummary || {}), tenantIsolationTests: tests, tenantIsolationFailures: failures };
  await saveState(state);
  console.log(`TENANT_TESTS=${tests} FAILURES=${failures}`);
  if (failures) process.exitCode = 1;
}

main().catch(async error => {
  console.error(`[FAIL] QA tenant isolation stopped — ${error.message}`);
  if (state) {
    state.testSummary = { ...(state.testSummary || {}), tenantIsolationTests: tests, tenantIsolationFailures: failures + 1, stopped: error.message };
    try {
      await saveState(state);
    } catch (saveError) {
      console.error(`[FAIL] Could not save QA state — ${saveError.message}`);
    }
  }
  process.exitCode = 1;
});
