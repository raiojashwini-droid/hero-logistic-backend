const crypto = require('node:crypto');
const path = require('node:path');
const {
  check,
  dataOf,
  expectStatus,
  listOf,
  login,
  request,
  record,
  saveState
} = require('./qa_helpers');

const runId = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14) + crypto.randomBytes(2).toString('hex');
const suffix = runId.toUpperCase();
const state = {
  runId,
  records: [],
  alpha: {},
  beta: {}
};
let tests = 0;
let failures = 0;

function test(name, passed, status, reason = '') {
  tests++;
  if (!check(name, passed, status, reason)) failures++;
}

function requireValue(value, label) {
  if (!value) throw new Error(`Cannot continue without ${label}`);
  return value;
}

async function main() {
  const superEmail = process.env.QA_SUPER_ADMIN_EMAIL || 'super-admin@hero.com';
  const superPassword = process.env.QA_SUPER_ADMIN_PASSWORD || '123456';
  const alphaName = `QA-Alpha Transport ${suffix}`;
  const alphaAdminEmail = `qa-alpha-admin-${suffix.toLowerCase()}@example.test`;
  const alphaAdminPassword = `QA-Alpha-Admin-${suffix}`;
  const superAdminLogin = await login(superEmail, superPassword, '198.51.100.10');
  test(
    'Super Admin login',
    superAdminLogin.response.status === 200 && Boolean(superAdminLogin.token),
    superAdminLogin.response.status
  );
  requireValue(superAdminLogin.token, 'Super Admin access token');

  const companyResponse = await request('POST', '/companies', {
    token: superAdminLogin.token,
    ip: '198.51.100.10',
    body: {
      name: alphaName,
      adminEmail: alphaAdminEmail,
      adminPassword: alphaAdminPassword,
      status: 'ACTIVE'
    }
  });
  const alphaCompany = dataOf(companyResponse);
  test('Create Alpha company and admin', companyResponse.status === 201 && Boolean(alphaCompany?.id), companyResponse.status);
  if (alphaCompany?.id) {
    state.alpha.companyId = alphaCompany.id;
    state.alpha.companyName = alphaName;
    state.alpha.adminEmail = alphaAdminEmail;
    state.alpha.adminPassword = alphaAdminPassword;
    record(state, 'Alpha', 'company', alphaName, alphaCompany);
    if (Array.isArray(alphaCompany.users)) {
      const admin = alphaCompany.users.find(user => user.email === alphaAdminEmail);
      if (admin) {
        state.alpha.adminUserId = admin.id;
        record(state, 'Alpha', 'admin-user', admin.name, admin);
      }
    }
  }
  await saveState(state);

  const alphaAdminLogin = await login(alphaAdminEmail, alphaAdminPassword, '198.51.100.11');
  test('Company Admin login', alphaAdminLogin.response.status === 200 && Boolean(alphaAdminLogin.token), alphaAdminLogin.response.status);
  const adminToken = requireValue(alphaAdminLogin.token, 'Alpha admin access token');
  state.alpha.adminUserId = alphaAdminLogin.user?.id || state.alpha.adminUserId || null;

  const branchName = `QA-Alpha Branch ${suffix}`;
  const branchResponse = await request('POST', '/company-admin/branches', {
    token: adminToken,
    ip: '198.51.100.11',
    body: { name: branchName, location: `QA-Alpha Yard ${suffix}` }
  });
  const branch = dataOf(branchResponse);
  test('Create Alpha branch', branchResponse.status === 201 && Boolean(branch?.id), branchResponse.status);
  if (branch?.id) {
    state.alpha.branchId = branch.id;
    record(state, 'Alpha', 'branch', branchName, branch);
  }

  const customerName = `QA-Alpha Customer ${suffix}`;
  const customerEmail = `qa-alpha-customer-${suffix.toLowerCase()}@example.test`;
  const customerResponse = await request('POST', '/customers', {
    token: adminToken,
    ip: '198.51.100.11',
    body: {
      name: customerName,
      email: customerEmail,
      contactName: `QA-Alpha Contact ${suffix}`,
      phone: '5550100100',
      type: 'CORPORATE',
      status: 'ACTIVE',
      branchId: branch?.id
    }
  });
  const customer = dataOf(customerResponse);
  test('Create Alpha customer', customerResponse.status === 201 && Boolean(customer?.id), customerResponse.status);
  if (customer?.id) {
    state.alpha.customerId = customer.id;
    state.alpha.customerName = customerName;
    record(state, 'Alpha', 'customer', customerName, customer);
  }

  if (customer?.id) {
    const rateCardName = `QA-Alpha Freight Rate ${suffix}`;
    const rateCardResponse = await request('POST', `/customers/${customer.id}/rate-cards`, {
      token: adminToken,
      ip: '198.51.100.11',
      body: {
        name: rateCardName,
        unit: 'Per Load',
        baseRate: 1500,
        category: 'QA-General Freight',
        gst: '10%',
        status: 'Active'
      }
    });
    const rateCard = dataOf(rateCardResponse);
    test('Create customer rate card', rateCardResponse.status === 201 && Boolean(rateCard?.id), rateCardResponse.status);
    if (rateCard?.id) {
      state.alpha.rateCardId = rateCard.id;
      record(state, 'Alpha', 'rate-card', rateCardName, rateCard);
    }
  }

  async function createVehicle(category, kind) {
    const name = `QA-Alpha ${kind} ${suffix}`;
    const rego = `QA-${kind}-${suffix}`;
    const response = await request('POST', '/company-admin/vehicles', {
      token: adminToken,
      ip: '198.51.100.11',
      body: {
        rego,
        plate: rego,
        vin: `QA-VIN-${kind}-${suffix}`,
        make: 'QA-Transport',
        model: `QA-${kind}-Model`,
        year: 2026,
        category,
        status: 'IDLE',
        branchId: branch?.id
      }
    });
    const vehicle = dataOf(response);
    test(`Create Alpha ${kind.toLowerCase()}`, response.status === 201 && Boolean(vehicle?.id), response.status);
    if (vehicle?.id) {
      state.alpha[`${kind.toLowerCase()}Id`] = vehicle.id;
      state.alpha[`${kind.toLowerCase()}Rego`] = vehicle.rego;
      record(state, 'Alpha', kind.toLowerCase(), name, vehicle);
    }
    return vehicle;
  }

  const truck = await createVehicle('TRUCK', 'Truck');
  const trailer = await createVehicle('TRAILER', 'Trailer');

  const driverEmail = `qa-alpha-driver-${suffix.toLowerCase()}@example.test`;
  const driverName = `QA-Alpha Driver ${suffix}`;
  const driverResponse = await request('POST', '/company-admin/drivers', {
    token: adminToken,
    ip: '198.51.100.11',
    body: {
      firstName: `QA-Alpha-${suffix}`,
      lastName: 'Driver',
      email: driverEmail,
      phone: '5550100200',
      driverCode: `QA-DRV-${suffix}`,
      branchId: branch?.id,
      licenseType: 'HC',
      licenseNumber: `QA-LIC-${suffix}`,
      licenseExpiry: '2032-12-31',
      status: 'AVAILABLE',
      payType: 'Flat',
      payRate: 1500
    }
  });
  const driver = dataOf(driverResponse);
  const tempPassword = driver?.temporaryPassword;
  test(
    'Create driver without password returns a non-default temporaryPassword',
    driverResponse.status === 201 && Boolean(driver?.id) && Boolean(tempPassword) && tempPassword !== '123456',
    driverResponse.status,
    tempPassword ? `temporaryPassword present; default=false` : 'temporaryPassword missing'
  );
  if (driver?.id) {
    state.alpha.driverId = driver.id;
    state.alpha.driverUserId = driver.userId;
    state.alpha.driverEmail = driverEmail;
    state.alpha.driverTempPassword = tempPassword;
    record(state, 'Alpha', 'driver', driverName, driver);
  }
  await saveState(state);

  if (driver?.id) {
    const prismaPath = path.resolve(__dirname, '../../../src/utils/prismaClient.js');
    const prisma = require(prismaPath);
    const beforeCount = await prisma.user.count({ where: { email: driverEmail } });
    const duplicateResponse = await request('POST', '/company-admin/drivers', {
      token: adminToken,
      ip: '198.51.100.11',
      body: {
        firstName: `QA-Alpha-Duplicate-${suffix}`,
        lastName: 'Driver',
        email: driverEmail,
        driverCode: `QA-DUP-${suffix}`,
        branchId: branch?.id,
        licenseNumber: `QA-DUPLICATE-LIC-${suffix}`,
        payType: 'Flat',
        payRate: 1500
      }
    });
    const afterCount = await prisma.user.count({ where: { email: driverEmail } });
    test('Duplicate driver email returns 409', duplicateResponse.status === 409, duplicateResponse.status);
    test('Duplicate driver request does not create another User', beforeCount === 1 && afterCount === 1, duplicateResponse.status, `users before=${beforeCount}, after=${afterCount}`);
    await prisma.$disconnect();
  }

  const driverLogin = driver?.temporaryPassword
    ? await login(driverEmail, driver.temporaryPassword, '198.51.100.12')
    : { response: { status: 0 }, token: null, user: null };
  test('Driver login with temporary password', driverLogin.response.status === 200 && Boolean(driverLogin.token), driverLogin.response.status);
  const driverToken = driverLogin.token;
  state.alpha.driverUserId = driverLogin.user?.id || state.alpha.driverUserId;
  await saveState(state);

  if (driverToken && driver?.id) {
    const checklistResponse = await request('POST', '/driver-portal/checklists', {
      token: driverToken,
      ip: '198.51.100.12',
      body: {
        vehicleRef: truck?.rego || `QA-TRUCK-${suffix}`,
        trailerRef: trailer?.rego || `QA-TRAILER-${suffix}`,
        isDraft: false,
        totalItems: 1,
        passedCount: 0,
        failedCount: 1,
        naCount: 0,
        notes: `QA-Alpha failed pre-start item ${suffix}`,
        items: {
          create: [{
            itemNumber: 1,
            itemLabel: `QA-Alpha Failed Safety Item ${suffix}`,
            status: 'FAIL',
            notes: `QA-Alpha pre-start test ${suffix}`
          }]
        }
      }
    });
    const checklist = dataOf(checklistResponse)?.checklist;
    test('Driver submits pre-start checklist with one failed item', checklistResponse.status >= 200 && checklistResponse.status < 300 && Boolean(checklist?.id), checklistResponse.status);
    if (checklist?.id) {
      state.alpha.checklistId = checklist.id;
      record(state, 'Alpha', 'pre-start-checklist', `QA-Alpha Checklist ${suffix}`, checklist);
    }

    const visibleChecklists = await request('GET', `/company-admin/safety-checklists?driverId=${encodeURIComponent(driver.id)}`, {
      token: adminToken,
      ip: '198.51.100.11'
    });
    const visibleRows = dataOf(visibleChecklists)?.checklists || [];
    test(
      'Admin safety checklist list includes the driver checklist and driverId filter',
      visibleChecklists.status === 200 && visibleRows.some(row => row.driverId === driver.id && row.failedCount === 1),
      visibleChecklists.status,
      `matching records=${visibleRows.filter(row => row.driverId === driver.id).length}`
    );
  }

  const loadRef = `QA-ALPHA-LOAD-${suffix}`;
  const loadPayload = {
    loadRef,
    type: 'General Freight',
    status: 'PLANNED',
    loadDate: new Date().toISOString(),
    companyId: state.alpha.companyId,
    branchId: branch?.id,
    customerId: customer?.id,
    driverId: driver?.id,
    truckId: truck?.id,
    trailerId: trailer?.id,
    rate: 1500,
    notes: `QA-Alpha full lifecycle ${suffix}`,
    stops: [
      {
        type: 'PICKUP',
        sequenceIndex: 0,
        address: `QA-Alpha Pickup ${suffix}`,
        contactName: `QA-Alpha Pickup Contact ${suffix}`
      },
      {
        type: 'DELIVERY',
        sequenceIndex: 1,
        address: `QA-Alpha Delivery ${suffix}`,
        contactName: `QA-Alpha Delivery Contact ${suffix}`
      }
    ],
    items: [{
      stockRef: `QA-ALPHA-ITEM-${suffix}`,
      description: `QA-Alpha Freight Item ${suffix}`,
      category: 'General Freight',
      quantity: 1,
      weight: 150,
      customerId: customer?.id,
      notes: `QA-Alpha item ${suffix}`
    }]
  };
  const loadResponse = await request('POST', '/company-admin/loads', {
    token: adminToken,
    ip: '198.51.100.11',
    body: loadPayload
  });
  const load = dataOf(loadResponse);
  test('Create full Alpha load', loadResponse.status === 201 && Boolean(load?.id), loadResponse.status);
  if (load?.id) {
    state.alpha.loadId = load.id;
    state.alpha.loadRef = loadRef;
    record(state, 'Alpha', 'load', loadRef, load);
  }
  await saveState(state);

  if (load?.id) {
    const fetched = await request('GET', `/company-admin/loads/${load.id}`, {
      token: adminToken,
      ip: '198.51.100.11'
    });
    const fetchedLoad = dataOf(fetched);
    test(
      'GET load preserves customer, driver, truck, two stops, and one item',
      fetched.status === 200 &&
        fetchedLoad?.customerId === customer?.id &&
        fetchedLoad?.driverId === driver?.id &&
        fetchedLoad?.truckId === truck?.id &&
        fetchedLoad?.stops?.length === 2 &&
        fetchedLoad?.items?.length === 1,
      fetched.status,
      `stops=${fetchedLoad?.stops?.length || 0}, items=${fetchedLoad?.items?.length || 0}`
    );

    await new Promise(resolve => setTimeout(resolve, 16000));
    const duplicateLoad = await request('POST', '/company-admin/loads', {
      token: adminToken,
      ip: '198.51.100.11',
      body: loadPayload
    });
    const duplicateLoadData = dataOf(duplicateLoad);
    test('Duplicate loadRef returns clear HTTP 400', duplicateLoad.status === 400, duplicateLoad.status);
    if (duplicateLoadData?.id && duplicateLoadData.id !== load.id) {
      record(state, 'Alpha', 'unexpected-duplicate-load', `QA-Alpha Duplicate Load ${suffix}`, duplicateLoadData);
    }

    const dispatchResponse = await request('PUT', `/company-admin/loads/${load.id}`, {
      token: adminToken,
      ip: '198.51.100.11',
      body: { status: 'DISPATCHED' }
    });
    test('Dispatch Alpha load', dispatchResponse.status >= 200 && dispatchResponse.status < 300, dispatchResponse.status);
    const jobsResponse = driverToken
      ? await request('GET', '/driver-portal/jobs', { token: driverToken, ip: '198.51.100.12' })
      : { status: 0, body: null };
    const jobs = listOf(jobsResponse);
    test('Driver jobs includes dispatched Alpha load', jobsResponse.status === 200 && jobs.some(job => job.dbId === load.id || job.reference === loadRef), jobsResponse.status);
  }

  if (driverToken) {
    const todayResponse = await request('GET', '/driver-portal/timesheet/today', { token: driverToken, ip: '198.51.100.12' });
    test('Driver timesheet today', todayResponse.status === 200, todayResponse.status);
    const clockIn = await request('POST', '/driver-portal/timesheets/clock-in', {
      token: driverToken,
      ip: '198.51.100.12',
      body: { location: `QA-Alpha Clock-In ${suffix}` }
    });
    test('Driver timesheet clock-in', clockIn.status >= 200 && clockIn.status < 300, clockIn.status);
    const breakStart = await request('POST', '/driver-portal/timesheets/toggle-break', {
      token: driverToken,
      ip: '198.51.100.12',
      body: { action: 'start', location: `QA-Alpha Break ${suffix}` }
    });
    test('Driver timesheet break start', breakStart.status >= 200 && breakStart.status < 300, breakStart.status);
    const breakEnd = await request('POST', '/driver-portal/timesheets/toggle-break', {
      token: driverToken,
      ip: '198.51.100.12',
      body: { action: 'end', location: `QA-Alpha Break End ${suffix}` }
    });
    test('Driver timesheet break end', breakEnd.status >= 200 && breakEnd.status < 300, breakEnd.status);
    const noteResponse = await request('POST', '/driver-portal/timesheets/notes', {
      token: driverToken,
      ip: '198.51.100.12',
      body: { note: `QA-Alpha Timesheet Note ${suffix}`, location: `QA-Alpha Depot ${suffix}` }
    });
    test('Driver timesheet note', noteResponse.status >= 200 && noteResponse.status < 300, noteResponse.status);
    const clockOut = await request('POST', '/driver-portal/timesheets/clock-out', {
      token: driverToken,
      ip: '198.51.100.12',
      body: { location: `QA-Alpha Clock-Out ${suffix}` }
    });
    test('Driver timesheet clock-out', clockOut.status >= 200 && clockOut.status < 300, clockOut.status);
    const submitTimesheet = await request('POST', '/driver-portal/timesheets/submit', {
      token: driverToken,
      ip: '198.51.100.12',
      body: { notes: `QA-Alpha Submitted Timesheet ${suffix}` }
    });
    test('Driver timesheet submit', submitTimesheet.status >= 200 && submitTimesheet.status < 300, submitTimesheet.status);

    const notificationsResponse = await request('GET', '/driver-portal/notifications', { token: driverToken, ip: '198.51.100.12' });
    const notifications = dataOf(notificationsResponse)?.notifications || [];
    test('Driver notifications list', notificationsResponse.status === 200, notificationsResponse.status);
    if (notifications[0]?.id) {
      const readResponse = await request('PATCH', `/driver-portal/notifications/${notifications[0].id}/read`, {
        token: driverToken,
        ip: '198.51.100.12'
      });
      test('Driver notification read', readResponse.status >= 200 && readResponse.status < 300, readResponse.status);
    } else {
      test('Driver notification read', false, notificationsResponse.status, 'no notification available to mark read');
    }
    const readAll = await request('PATCH', '/driver-portal/notifications/read-all', {
      token: driverToken,
      ip: '198.51.100.12'
    });
    test('Driver notifications read-all', readAll.status >= 200 && readAll.status < 300, readAll.status);

    const driverMessage = await request('POST', '/driver-portal/messages', {
      token: driverToken,
      ip: '198.51.100.12',
      body: {
        recipientName: `QA-Alpha Dispatch ${suffix}`,
        content: `QA-Alpha Driver Message ${suffix}`
      }
    });
    const driverConversationId = dataOf(driverMessage)?.conversationId;
    test('Driver message send', driverMessage.status === 201 && Boolean(driverConversationId), driverMessage.status);
    const markMessages = await request('POST', '/driver-portal/messages/mark-all-read', {
      token: driverToken,
      ip: '198.51.100.12',
      body: {}
    });
    test('Driver messages mark-all-read', markMessages.status >= 200 && markMessages.status < 300, markMessages.status);

    const swapResponse = await request('POST', '/driver-portal/trailer-swap', {
      token: driverToken,
      ip: '198.51.100.12',
      body: {
        prevTrailerId: trailer?.id,
        newTrailerId: trailer?.id || `QA-NEW-TRAILER-${suffix}`,
        newTrailerName: `QA-Alpha Trailer ${suffix}`,
        newTrailerRego: trailer?.rego || `QA-TRL-${suffix}`,
        swapType: 'QA-Trailer Swap',
        reason: `QA-Routine ${suffix}`,
        location: `QA-Alpha Yard ${suffix}`,
        notes: `QA-Alpha Trailer Swap ${suffix}`,
        checklist: []
      }
    });
    test('Driver trailer swap', swapResponse.status >= 200 && swapResponse.status < 300, swapResponse.status);
  }

  if (load?.id && driverToken) {
    const pickup = await request('POST', '/driver-portal/pickup-load/confirm-pickup', {
      token: driverToken,
      ip: '198.51.100.12',
      body: { loadId: load.id }
    });
    test('Driver pickup confirmation', pickup.status >= 200 && pickup.status < 300, pickup.status);
    const delivery = await request('POST', '/driver-portal/delivery-pod/confirm-delivery', {
      token: driverToken,
      ip: '198.51.100.12',
      body: {
        loadId: load.id,
        mode: 'standard',
        photos: [`QA-Alpha-POD-${suffix}`],
        notes: `QA-Alpha delivery POD ${suffix}`
      }
    });
    test('Driver delivery POD confirmation', delivery.status >= 200 && delivery.status < 300, delivery.status);
    const deliveredLoadResponse = await request('GET', `/company-admin/loads/${load.id}`, {
      token: adminToken,
      ip: '198.51.100.11'
    });
    const deliveredLoad = dataOf(deliveredLoadResponse);
    test('Load status becomes DELIVERED', deliveredLoadResponse.status === 200 && deliveredLoad?.status === 'DELIVERED', deliveredLoadResponse.status, `status=${deliveredLoad?.status || 'missing'}`);

    const invoiceResponse = await request('GET', '/customer-invoices', {
      token: adminToken,
      ip: '198.51.100.11'
    });
    const invoices = listOf(invoiceResponse);
    const invoice = invoices.find(row => row.loadId === load.id);
    const invoiceItems = Array.isArray(invoice?.items) ? invoice.items : [];
    const invoiceItem = invoiceItems[0] || {};
    const subtotal = Number(invoiceItem.amount ?? invoiceItem.rate ?? 0);
    const gst = Number(invoiceItem.gst ?? 0);
    const total = Number(invoiceItem.total ?? invoice?.amount ?? 0);
    test(
      'Customer invoice totals: subtotal 1500, GST 150, total 1650',
      invoiceResponse.status === 200 &&
        Boolean(invoice) &&
        Math.abs(subtotal - 1500) < 0.01 &&
        Math.abs(gst - 150) < 0.01 &&
        Math.abs(total - 1650) < 0.01,
      invoiceResponse.status,
      `subtotal=${subtotal}, GST=${gst}, total=${total}`
    );
    if (invoice?.id) {
      state.alpha.invoiceId = invoice.id;
      record(state, 'Alpha', 'invoice', `QA-Alpha Invoice for ${loadRef}`, invoice);
    }

    const accountsInvoices = await request('GET', '/accounts/invoices', {
      token: adminToken,
      ip: '198.51.100.11'
    });
    const accountList = listOf(accountsInvoices);
    test(
      'Invoice visible in Accounts portal',
      accountsInvoices.status === 200 && accountList.some(row =>
        row.realId === invoice?.id ||
        row.id === invoice?.invoiceNumber ||
        row.loadId === load.loadNumber ||
        row.loadId === `LD-${load.id.slice(0, 5)}`
      ),
      accountsInvoices.status
    );

    const driverPayroll = await request('GET', '/driver-portal/payroll', {
      token: driverToken,
      ip: '198.51.100.12'
    });
    const payData = dataOf(driverPayroll);
    const payRecords = payData?.payRecords || payData?.records || payData?.payHistory || [];
    const expectedPayRecord = Array.isArray(payRecords)
      ? payRecords.find(row => row.id === state.alpha.payPeriodId || row.loadRef === loadRef || Number(row.amount) === 1500) || payRecords[0]
      : null;
    const driverPayAmount = Number(
      expectedPayRecord?.amount ??
      expectedPayRecord?.grossEarnings ??
      expectedPayRecord?.gross ??
      expectedPayRecord?.netPay
    );
    const adminPayroll = await request('GET', '/company-admin/payroll/driver-pay', {
      token: adminToken,
      ip: '198.51.100.11'
    });
    const adminPays = listOf(adminPayroll);
    const adminPay = adminPays.find(row => row.driverId === driver.id || row.driver?.id === driver.id);
    const adminPayAmount = Number(
      adminPay?.grossEarnings ??
      adminPay?.loadAllowance ??
      adminPay?.basePay ??
      adminPay?.amount
    );
    test(
      'Driver and Company Admin payroll show the same 1500 credit',
      driverPayroll.status === 200 &&
        adminPayroll.status === 200 &&
        driverPayAmount === 1500 &&
        adminPayAmount === 1500,
      driverPayroll.status,
      `driver=${Number.isFinite(driverPayAmount) ? driverPayAmount : 'missing'}, admin=${Number.isFinite(adminPayAmount) ? adminPayAmount : 'missing'}`
    );

    const historyResponse = await request('GET', '/driver-portal/payroll/history', {
      token: driverToken,
      ip: '198.51.100.12'
    });
    const payHistory = dataOf(historyResponse)?.history || [];
    test('Driver payroll history', historyResponse.status === 200, historyResponse.status);
    if (payHistory[0]?.id) {
      state.alpha.payPeriodId = payHistory[0].id;
      record(state, 'Alpha', 'pay-period', `QA-Alpha Pay Period ${suffix}`, payHistory[0]);
      const payslip = await request('GET', `/driver-portal/payroll/${payHistory[0].id}/payslip`, {
        token: driverToken,
        ip: '198.51.100.12'
      });
      test('Driver payslip', payslip.status === 200, payslip.status);
    } else {
      test('Driver payslip', false, historyResponse.status, 'no pay-period record returned');
    }

    const finalPayroll = await request('GET', '/driver-portal/payroll', {
      token: driverToken,
      ip: '198.51.100.12'
    });
    test('Driver payroll summary', finalPayroll.status === 200, finalPayroll.status);
  }

  if (state.alpha.companyId) {
    const customerUserEmail = `qa-alpha-customer-user-${suffix.toLowerCase()}@example.test`;
    const customerUserPassword = `QA-Alpha-Customer-${suffix}`;
    const customerUserResponse = await request('POST', '/users', {
      token: adminToken,
      ip: '198.51.100.11',
      body: {
        name: `QA-Alpha Customer User ${suffix}`,
        email: customerUserEmail,
        password: customerUserPassword,
        role: 'CUSTOMER',
        status: 'ACTIVE',
        companyId: state.alpha.companyId
      }
    });
    const customerUser = dataOf(customerUserResponse);
    test('Create Alpha customer portal user', customerUserResponse.status === 201 && Boolean(customerUser?.id), customerUserResponse.status);
    if (customerUser?.id) {
      state.alpha.customerUserId = customerUser.id;
      state.alpha.customerUserEmail = customerUserEmail;
      state.alpha.customerUserPassword = customerUserPassword;
      record(state, 'Alpha', 'customer-user', customerUser.name, customerUser);
    }

    if (customerUser?.id) {
      const customerLogin = await login(customerUserEmail, customerUserPassword, '198.51.100.13');
      test('Customer portal user login', customerLogin.response.status === 200 && Boolean(customerLogin.token), customerLogin.response.status);
      if (customerLogin.token) {
        const message = await request('POST', '/messages', {
          token: customerLogin.token,
          ip: '198.51.100.13',
          body: {
            recipientName: `QA-Alpha Dispatch ${suffix}`,
            subject: `QA-Alpha Customer Message ${suffix}`,
            content: `QA-Alpha Customer-to-Dispatch message ${suffix}`
          }
        });
        const messageRecord = dataOf(message);
        test('Customer user sends message to dispatch', message.status === 201 && Boolean(messageRecord?.id), message.status);
        if (messageRecord?.id) {
          state.alpha.customerMessageId = messageRecord.id;
          state.alpha.conversationId = messageRecord.conversationId;
          record(state, 'Alpha', 'message', `QA-Alpha Customer Message ${suffix}`, messageRecord);
        }
        const depot = await request('GET', '/conversations/depot', {
          token: adminToken,
          ip: '198.51.100.11'
        });
        const conversations = dataOf(depot)?.conversations || [];
        test(
          'Alpha dispatcher/admin can see customer message',
          depot.status === 200 && conversations.some(conv =>
            conv.messages?.some(entry => entry.text?.includes(`QA-Alpha Customer-to-Dispatch message ${suffix}`))
          ),
          depot.status
        );
      }
    }
  }

  if (state.alpha.branchId) {
    const warehouseName = `QA-Alpha Warehouse ${suffix}`;
    const warehouseCode = `QA-WH-${suffix}`;
    const warehouseResponse = await request('POST', '/company-admin/warehouse', {
      token: adminToken,
      ip: '198.51.100.11',
      body: {
        code: warehouseCode,
        name: warehouseName,
        type: 'General',
        status: 'Active',
        branchId: state.alpha.branchId,
        street: `QA-Alpha Street ${suffix}`,
        suburb: `QA-Alpha Suburb ${suffix}`,
        state: 'QA'
      }
    });
    const warehouse = dataOf(warehouseResponse);
    test('Create Alpha warehouse', warehouseResponse.status === 201 && Boolean(warehouse?.id), warehouseResponse.status);
    if (warehouse?.id) {
      state.alpha.warehouseId = warehouse.id;
      record(state, 'Alpha', 'warehouse', warehouseName, warehouse);
      const locationName = `QA-Alpha Sub-location ${suffix}`;
      const locationResponse = await request('POST', `/company-admin/warehouse/${warehouse.id}/locations`, {
        token: adminToken,
        ip: '198.51.100.11',
        body: { name: locationName, area: `QA-Alpha Area ${suffix}`, type: 'Floor', bins: 2, capacity: 50 }
      });
      const location = dataOf(locationResponse);
      test('Create warehouse sub-location', locationResponse.status === 201 && Boolean(location?.id), locationResponse.status);
      if (location?.id) {
        state.alpha.warehouseLocationId = location.id;
        record(state, 'Alpha', 'warehouse-location', locationName, location);
      }
      const stockName = `QA-Alpha Stock ${suffix}`;
      const stockResponse = await request('POST', `/company-admin/warehouse/${warehouse.id}/stock`, {
        token: adminToken,
        ip: '198.51.100.11',
        body: {
          sku: `QA-SKU-${suffix}`,
          stockRef: `QA-STOCK-${suffix}`,
          description: stockName,
          quantity: 1,
          location: locationName,
          warehouseId: warehouse.id
        }
      });
      const stock = dataOf(stockResponse);
      test('Add stock at warehouse sub-location', stockResponse.status === 201 && Boolean(stock?.id), stockResponse.status);
      if (stock?.id) {
        state.alpha.warehouseStockId = stock.id;
        record(state, 'Alpha', 'warehouse-stock', stockName, stock);
      }
    }

    const warehouseChecklist = await request('POST', '/warehouse-portal/safety-checklists', {
      token: adminToken,
      ip: '198.51.100.11',
      body: {
        vehicleRef: `QA-Alpha Warehouse Vehicle ${suffix}`,
        trailerRef: `QA-Alpha Warehouse Trailer ${suffix}`,
        notes: `QA-Alpha Warehouse Safety Checklist ${suffix}`,
        isDraft: false,
        items: [{ label: `QA-Alpha Warehouse Item ${suffix}`, status: 'pass' }]
      }
    });
    test('Warehouse safety checklist submit', warehouseChecklist.status >= 200 && warehouseChecklist.status < 300, warehouseChecklist.status);
    if (dataOf(warehouseChecklist)?.checklistId) {
      record(state, 'Alpha', 'warehouse-checklist', `QA-Alpha Warehouse Checklist ${suffix}`, {
        id: dataOf(warehouseChecklist).checklistId
      });
    }
  }

  state.testSummary = { tests, failures };
  await saveState(state);
  console.log(`LIFECYCLE_TESTS=${tests} FAILURES=${failures}`);
  console.log(`QA_STATE=${path.join(__dirname, 'qa-state.json')}`);
  if (failures) process.exitCode = 1;
}

main().catch(async error => {
  console.error(`[FAIL] QA lifecycle stopped — ${error.message}`);
  try {
    state.testSummary = { tests, failures: failures + 1, stopped: error.message };
    await saveState(state);
  } catch {}
  process.exitCode = 1;
});
