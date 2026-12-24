const prisma = require('../utils/prismaClient');
const syncMissingVehicleColumns = require('../utils/syncDbColumns');
const { sendSuccess, sendList, sendError } = require('../utils/apiResponse');
const { buildPrismaQuery, buildPaginationMeta } = require('../utils/queryBuilder');
const { HTTP_STATUS, ERROR_CODES } = require('../config/constants');

const { getTenantWhere, resolveCompanyId } = require('../middlewares/tenantResolver');

// Get effective companyId from request context safely
const getEffectiveCompanyId = (req) => {
  return resolveCompanyId(req);
};

// Get all Customers with pagination, sorting and filtering
exports.getAll = async (req, res, next) => {
  try {
    const { where, skip, take, orderBy, currentPage, pageSize } = buildPrismaQuery(req.query);
    const companyId = getEffectiveCompanyId(req);

    if (req.user?.role !== 'SUPER_ADMIN') {
      if (!companyId) {
        const meta = buildPaginationMeta(0, currentPage, pageSize, req.query.sort);
        return sendList(res, [], meta);
      }
      where.companyId = companyId;
    } else if (req.query.companyId) {
      where.companyId = req.query.companyId;
    } else if (companyId) {
      where.companyId = companyId;
    } else {
      const meta = buildPaginationMeta(0, currentPage, pageSize, req.query.sort);
      return sendList(res, [], meta);
    }
    await syncMissingVehicleColumns().catch(() => {});

    if (req.user && req.user.role === 'DISPATCHER' && req.user.branchId && !req.user.permissions?.includes('dispatch.cross_branch.view')) {
      where.branchId = req.user.branchId;
    }

    const [data, total] = await Promise.all([
      prisma.customer.findMany({
        where, skip, take, orderBy,
        include: {
          accountManager: true,
          loads: { take: 5, orderBy: { createdAt: 'desc' } }
        }
      }),
      prisma.customer.count({ where })
    ]);

    const meta = buildPaginationMeta(total, currentPage, pageSize, req.query.sort);
    return sendList(res, data, meta);
  } catch (error) {
    next(error);
  }
};

// Single dedicated endpoint for Customers Portal menu
exports.getPortalData = async (req, res, next) => {
  try {
    const companyId = getEffectiveCompanyId(req);

    if (!companyId) {
      return sendSuccess(res, {
        customers: [],
        users: [],
        branches: [],
        stats: {
          totalCustomers: 0,
          activeCustomers: 0,
          customersThisMonth: 0,
          inactiveCustomers: 0,
          topCustomer: 'N/A'
        }
      });
    }

    await syncMissingVehicleColumns().catch(() => {});

    const companyWhere = { companyId };
    // Customer portal: a linked customer only sees its own customer record and the customer-portal users
    const scopedCustomerId = await require('../utils/customerScope').getCustomerScopeId(req);

    const dbCustomers = await prisma.customer.findMany({
      where: scopedCustomerId ? { ...companyWhere, id: scopedCustomerId } : companyWhere,
      include: {
        accountManager: true,
        loads: { take: 5, orderBy: { createdAt: 'desc' } }
      },
      orderBy: { createdAt: 'desc' }
    }).catch(() => []);

    const [dbUsers, dbBranches] = await Promise.all([
      prisma.user.findMany({
        where: scopedCustomerId ? { ...companyWhere, role: 'CUSTOMER' } : companyWhere,
        select: { id: true, name: true, email: true, role: true },
        orderBy: { createdAt: 'asc' }
      }).catch(() => []),
      prisma.branch.findMany({
        where: companyWhere,
        select: { id: true, name: true, location: true },
        orderBy: { name: 'asc' }
      }).catch(() => [])
    ]);

    const mappedCustomers = dbCustomers.map((c) => ({
      id: c.id,
      companyId: c.companyId,
      name: c.name,
      abn: c.abn || 'N/A',
      type: c.type === 'BUSINESS' ? 'Business' : c.type === 'CORPORATE' ? 'Corporate' : (c.type || 'Business'),
      contactName: c.contactName || 'N/A',
      contactEmail: c.email || 'N/A',
      contactPhone: c.phone || 'N/A',
      transportModules: Array.isArray(c.transportModules)
        ? c.transportModules
        : (c.transportModules ? (() => { try { return JSON.parse(c.transportModules); } catch (e) { return [c.transportModules]; } })() : ['General Freight']),
      billingTerms: c.billingTerms || '14 Days EOM',
      billingType: 'EOM',
      manager: c.accountManager ? `${c.accountManager.name || ''}`.trim() : 'N/A',
      status: c.status === 'INACTIVE' ? 'Inactive' : 'Active'
    }));

    const totalCustomers = mappedCustomers.length;
    const activeCustomers = mappedCustomers.filter(c => c.status === 'Active').length;
    const inactiveCustomers = mappedCustomers.filter(c => c.status === 'Inactive').length;
    const topCustomer = mappedCustomers[0]?.name || 'N/A';

    return sendSuccess(res, {
      customers: mappedCustomers,
      users: dbUsers,
      branches: dbBranches,
      stats: {
        totalCustomers,
        activeCustomers,
        customersThisMonth: totalCustomers,
        inactiveCustomers,
        topCustomer
      }
    });
  } catch (error) {
    next(error);
  }
};

// Get single Customer by ID
exports.getById = async (req, res, next) => {
  try {
    const companyId = getEffectiveCompanyId(req);
    const where = { id: req.params.id };

    if (req.user?.role !== 'SUPER_ADMIN') {
      if (!companyId) {
        return sendError(res, {
          code: ERROR_CODES.NOT_FOUND,
          message: 'Customer not found'
        }, HTTP_STATUS.NOT_FOUND);
      }
      where.companyId = companyId;
    }

    if (req.user && req.user.role === 'DISPATCHER' && req.user.branchId && !req.user.permissions?.includes('dispatch.cross_branch.view')) {
      where.branchId = req.user.branchId;
    }

    const data = await prisma.customer.findFirst({
      where,
      include: {
        accountManager: true,
        loads: true
      }
    });
    
    if (!data) {
      return sendError(res, {
        code: ERROR_CODES.NOT_FOUND,
        message: 'Customer not found'
      }, HTTP_STATUS.NOT_FOUND);
    }
    
    const formattedData = {
      ...data,
      transportModules: Array.isArray(data.transportModules)
        ? data.transportModules
        : (data.transportModules ? (() => { try { return JSON.parse(data.transportModules); } catch (e) { return [data.transportModules]; } })() : ['General Freight'])
    };
    
    return sendSuccess(res, formattedData);
  } catch (error) {
    next(error);
  }
};

// Create new Customer
exports.create = async (req, res, next) => {
  try {
    const raw = { ...req.body };
    const payload = {};
    const companyId = getEffectiveCompanyId(req);

    if (req.user?.role !== 'SUPER_ADMIN') {
      if (!companyId) {
        return sendError(res, {
          code: ERROR_CODES.UNAUTHORIZED_ACCESS,
          message: 'Company context required to create customer'
        }, HTTP_STATUS.FORBIDDEN);
      }
      payload.companyId = companyId;
    } else {
      payload.companyId = raw.companyId || companyId;
    }

    const trimmedName = (raw.name || raw.companyName || 'New Customer').trim();
    payload.name = trimmedName;

    // Duplicate prevention & idempotency check
    if (payload.companyId) {
      const existingCustomer = await prisma.customer.findFirst({
        where: {
          companyId: payload.companyId,
          name: trimmedName
        }
      });
      if (existingCustomer) {
        const ageMs = Date.now() - new Date(existingCustomer.createdAt).getTime();
        // If created within the last 15 seconds, return existing record (idempotent duplicate request)
        if (ageMs < 15000) {
          return sendSuccess(res, existingCustomer, HTTP_STATUS.OK);
        }
        return sendError(res, {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: `A customer named '${trimmedName}' already exists in your company.`
        }, HTTP_STATUS.BAD_REQUEST);
      }
    }

    if (raw.abn) payload.abn = String(raw.abn);
    if (raw.contactName || raw.primaryContact) payload.contactName = raw.contactName || raw.primaryContact;
    if (raw.email) payload.email = raw.email;
    if (raw.phone) payload.phone = raw.phone;
    if (raw.billingTerms) payload.billingTerms = raw.billingTerms;
    if (raw.transportModules !== undefined) {
      payload.transportModules = typeof raw.transportModules === 'string'
        ? raw.transportModules
        : JSON.stringify(raw.transportModules);
    } else {
      payload.transportModules = JSON.stringify(['General Freight']);
    }
    if (raw.branchId || req.user?.branchId) payload.branchId = raw.branchId || req.user?.branchId;

    if (raw.type) {
      const tUpper = String(raw.type).toUpperCase();
      payload.type = (tUpper === 'INDIVIDUAL') ? 'INDIVIDUAL' : (tUpper === 'CORPORATE') ? 'CORPORATE' : 'BUSINESS';
    }

    if (raw.status) {
      const sUpper = String(raw.status).toUpperCase();
      if (['ACTIVE', 'INACTIVE', 'SUSPENDED'].includes(sUpper)) {
        payload.status = sUpper;
      }
    }

    const data = await prisma.customer.create({
      data: payload,
      include: {
        loads: true
      }
    });

    // Optional: create the customer's portal login at the same time
    const portal = raw.portalAccess;
    if (portal && portal.enabled) {
      if (!PORTAL_MANAGER_ROLES.includes(String(req.user?.role || '').toUpperCase())) {
        await prisma.customer.delete({ where: { id: data.id } }).catch(() => null);
        return sendError(res, { code: ERROR_CODES.UNAUTHORIZED_ACCESS, message: 'Only company staff can create customer portal logins.' }, HTTP_STATUS.FORBIDDEN);
      }
      try {
        const result = await upsertPortalLogin({ customer: data, email: portal.email, password: portal.password, name: portal.name });
        return sendSuccess(res, {
          ...data,
          email: result.user.email,
          portalAccess: { enabled: true, email: result.user.email, status: result.user.status, temporaryPassword: result.temporaryPassword }
        }, HTTP_STATUS.CREATED);
      } catch (portalErr) {
        // Don't leave a half-created customer behind: the admin fixes the email and saves again
        await prisma.customer.delete({ where: { id: data.id } }).catch(() => null);
        if (portalErr && portalErr.status) {
          return sendError(res, { code: portalErr.code, message: portalErr.message }, portalErr.status);
        }
        throw portalErr;
      }
    }

    return sendSuccess(res, data, HTTP_STATUS.CREATED);
  } catch (error) {
    next(error);
  }
};

// Update Customer with Optimistic Concurrency check
exports.update = async (req, res, next) => {
  try {
    const { id } = req.params;
    const updateData = { ...req.body };
    delete updateData.companyId; // Never trust companyId from payload
    delete updateData.accountManagerId;
    delete updateData.manager;
    delete updateData.id;
    delete updateData.acn;
    delete updateData.category;
    delete updateData.creditLimit;
    delete updateData.branch;
    delete updateData.loads;
    delete updateData.billedLoads;
    delete updateData.loadItems;
    delete updateData.invoices;
    delete updateData.pricingProfiles;
    delete updateData.billingRules;
    delete updateData.createdAt;
    delete updateData.updatedAt;

    if (updateData.transportModules !== undefined) {
      updateData.transportModules = typeof updateData.transportModules === 'string'
        ? updateData.transportModules
        : JSON.stringify(updateData.transportModules);
    }

    if (updateData.type) {
      const tUpper = String(updateData.type).toUpperCase();
      updateData.type = (tUpper === 'INDIVIDUAL') ? 'INDIVIDUAL' : (tUpper === 'CORPORATE') ? 'CORPORATE' : 'BUSINESS';
    }

    if (updateData.status) {
      const sUpper = String(updateData.status).toUpperCase();
      if (['ACTIVE', 'INACTIVE', 'SUSPENDED'].includes(sUpper)) {
        updateData.status = sUpper;
      }
    }

    const companyId = getEffectiveCompanyId(req);
    
    const where = { id };
    if (req.user?.role !== 'SUPER_ADMIN') {
      if (!companyId) {
        return sendError(res, { code: ERROR_CODES.NOT_FOUND, message: 'Customer not found' }, HTTP_STATUS.NOT_FOUND);
      }
      where.companyId = companyId;
    }

    if (req.user && req.user.role === 'DISPATCHER' && req.user.branchId && !req.user.permissions?.includes('dispatch.cross_branch.view')) {
      where.branchId = req.user.branchId;
    }

    // Verify record exists & belongs to tenant
    const existing = await prisma.customer.findFirst({ where });
    if (!existing) {
      return sendError(res, { code: ERROR_CODES.NOT_FOUND, message: 'Customer not found' }, HTTP_STATUS.NOT_FOUND);
    }

    // The customer's email is its portal login link: changing it here would silently cut the login off
    if (updateData.email !== undefined && String(updateData.email || '').trim().toLowerCase() !== String(existing.email || '').trim().toLowerCase()) {
      const linkedLogin = await findPortalUser(existing);
      if (linkedLogin) {
        return sendError(res, {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'This customer has a portal login. Change its email from the "Portal Login" section instead.'
        }, HTTP_STATUS.BAD_REQUEST);
      }
    }

    const ifMatch = req.headers['if-match'];
    if (ifMatch && existing.version !== parseInt(ifMatch.replace(/"/g, ''), 10)) {
      return sendError(res, {
        code: ERROR_CODES.RESOURCE_CONFLICT,
        message: 'Resource was updated by another user or does not exist.'
      }, HTTP_STATUS.CONFLICT);
    }

    const data = await prisma.customer.update({
      where: { id: existing.id },
      data: updateData
    });
    return sendSuccess(res, data);
  } catch (error) {
    next(error);
  }
};

// Delete Customer
exports.delete = async (req, res, next) => {
  try {
    const { id } = req.params;
    const companyId = getEffectiveCompanyId(req);
    const where = { id };

    if (req.user?.role !== 'SUPER_ADMIN') {
      if (!companyId) return sendSuccess(res, null, HTTP_STATUS.NO_CONTENT);
      where.companyId = companyId;
    }

    const targetCustomer = await prisma.customer.findFirst({ where });

    if (!targetCustomer) {
      return sendError(res, { code: ERROR_CODES.NOT_FOUND, message: 'Customer not found' }, HTTP_STATUS.NOT_FOUND);
    }

    const custId = targetCustomer.id;

    // Delete or unlink all child dependent records cleanly prior to customer deletion
    if (prisma.customerPricingProfile) await prisma.customerPricingProfile.deleteMany({ where: { customerId: custId } }).catch(() => {});
    if (prisma.customerBillingRule) await prisma.customerBillingRule.deleteMany({ where: { customerId: custId } }).catch(() => {});
    if (prisma.customerInvoice) await prisma.customerInvoice.deleteMany({ where: { customerId: custId } }).catch(() => {});
    if (prisma.loadItem) await prisma.loadItem.updateMany({ where: { customerId: custId }, data: { customerId: null } }).catch(() => {});
    if (prisma.load) await prisma.load.updateMany({ where: { customerId: custId }, data: { customerId: null } }).catch(() => {});
    
    // Disconnect implicit many-to-many billedCustomers relation
    await prisma.customer.update({
      where: { id: custId },
      data: { billedLoads: { set: [] } }
    }).catch(() => {});
    await prisma.$executeRawUnsafe('DELETE FROM _LoadBilledCustomers WHERE B = ?', custId).catch(() => {});

    // Perform database deletion
    await prisma.customer.delete({ where: { id: custId } });

    return res.status(HTTP_STATUS.NO_CONTENT).send();
  } catch (error) {
    console.error('Customer delete error:', error);
    next(error);
  }
};

// Clean all customers for company context
exports.deleteAll = async (req, res, next) => {
  try {
    const companyId = getEffectiveCompanyId(req);
    if (!companyId && req.user?.role !== 'SUPER_ADMIN') {
      return sendError(res, { code: ERROR_CODES.UNAUTHORIZED_ACCESS, message: 'Company context required' }, HTTP_STATUS.FORBIDDEN);
    }
    const where = (req.user?.role === 'SUPER_ADMIN' && !companyId) ? {} : { companyId };
    
    const customers = await prisma.customer.findMany({ where, select: { id: true } }).catch(() => []);
    const custIds = customers.map(c => c.id);

    if (custIds.length > 0) {
      if (prisma.customerPricingProfile) await prisma.customerPricingProfile.deleteMany({ where: { customerId: { in: custIds } } }).catch(() => {});
      if (prisma.customerBillingRule) await prisma.customerBillingRule.deleteMany({ where: { customerId: { in: custIds } } }).catch(() => {});
      if (prisma.customerInvoice) await prisma.customerInvoice.deleteMany({ where: { customerId: { in: custIds } } }).catch(() => {});
      if (prisma.loadItem) await prisma.loadItem.updateMany({ where: { customerId: { in: custIds } }, data: { customerId: null } }).catch(() => {});
      if (prisma.load) await prisma.load.updateMany({ where: { customerId: { in: custIds } }, data: { customerId: null } }).catch(() => {});
      for (const cid of custIds) {
        await prisma.$executeRawUnsafe('DELETE FROM _LoadBilledCustomers WHERE B = ?', cid).catch(() => {});
      }
      await prisma.customer.deleteMany({ where: { id: { in: custIds } } }).catch(() => {});
    }

    return sendSuccess(res, { message: 'All customers cleared successfully' });
  } catch (error) {
    next(error);
  }
};

// Add contact to Customer (POST /api/v1/customers/:id/contacts)
exports.addContact = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { firstName, lastName, role, email, phone, isPrimary } = req.body;
    const companyId = getEffectiveCompanyId(req);

    if (!firstName) {
      return sendError(res, { code: ERROR_CODES.VALIDATION_ERROR, message: 'First name is required' }, HTTP_STATUS.BAD_REQUEST);
    }

    const where = { id };
    if (req.user?.role !== 'SUPER_ADMIN' && companyId) {
      where.companyId = companyId;
    }

    const customer = await prisma.customer.findFirst({ where });
    if (!customer) {
      return sendError(res, { code: ERROR_CODES.NOT_FOUND, message: 'Customer not found' }, HTTP_STATUS.NOT_FOUND);
    }

    const newContact = {
      id: Date.now().toString(),
      firstName,
      lastName: lastName || '',
      role: role || 'Contact',
      email: email || 'N/A',
      phone: phone || 'N/A',
      isPrimary: !!isPrimary,
      createdAt: new Date().toISOString()
    };

    const updateData = {
      contactName: `${firstName} ${lastName || ''}`.trim(),
      email: email || customer.email,
      phone: phone || customer.phone
    };

    const updatedCustomer = await prisma.customer.update({
      where: { id: customer.id },
      data: updateData
    });

    return sendSuccess(res, {
      contact: newContact,
      customer: updatedCustomer
    }, HTTP_STATUS.CREATED);
  } catch (error) {
    next(error);
  }
};

// Get contacts for Customer (GET /api/v1/customers/:id/contacts)
exports.getContacts = async (req, res, next) => {
  try {
    const { id } = req.params;
    const companyId = getEffectiveCompanyId(req);
    const where = { id };
    if (req.user?.role !== 'SUPER_ADMIN' && companyId) {
      where.companyId = companyId;
    }

    const customer = await prisma.customer.findFirst({ where });
    if (!customer) {
      return sendError(res, { code: ERROR_CODES.NOT_FOUND, message: 'Customer not found' }, HTTP_STATUS.NOT_FOUND);
    }

    const contacts = [];
    // Only build a contact if customer has a REAL contactName (not empty, not generic defaults)
    const rawContactName = (customer.contactName || '').trim();
    const isRealContact = rawContactName
      && rawContactName !== 'N/A'
      && rawContactName !== 'Primary Contact'
      && rawContactName !== 'Primary'
      && rawContactName !== 'Contact';

    if (isRealContact) {
      const parts = rawContactName.split(' ');
      const firstName = parts[0] || '';
      const lastName = parts.slice(1).join(' ') || '';
      const realEmail = (customer.email || '').trim();
      const isRealEmail = realEmail && realEmail !== 'N/A' && realEmail !== 'contact@example.com';
      const realPhone = (customer.phone || '').trim();
      const isRealPhone = realPhone && realPhone !== 'N/A';
      contacts.push({
        id: '1',
        firstName,
        lastName,
        role: 'Primary Contact',
        email: isRealEmail ? realEmail : '',
        phone: isRealPhone ? realPhone : '',
        isPrimary: true
      });
    }

    return sendSuccess(res, contacts);
  } catch (error) {
    next(error);
  }
};

// Get Rate Cards for Customer
exports.getRateCards = async (req, res, next) => {
  try {
    const { id } = req.params;
    const cards = await prisma.customerPricingProfile.findMany({
      where: { customerId: id, freightType: 'RATE_CARD' },
      orderBy: { createdAt: 'desc' }
    });
    const mapped = cards.map(c => ({
      id: c.id,
      name: c.name,
      unit: c.calculationMethod || 'Per Load',
      baseRate: c.baseRate || 0,
      gst: c.gstTreatment || '10%',
      status: c.isActive ? 'Active' : 'Inactive',
      category: c.transportNiche || 'General',
      createdAt: c.createdAt
    }));
    return sendSuccess(res, mapped);
  } catch (error) {
    next(error);
  }
};

// Add Rate Card to Customer
exports.addRateCard = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { name, unit, rate, baseRate, category, gst, status } = req.body;

    if (!name) {
      return sendError(res, { code: ERROR_CODES.VALIDATION_ERROR, message: 'Charge name is required' }, HTTP_STATUS.BAD_REQUEST);
    }

    const card = await prisma.customerPricingProfile.create({
      data: {
        customerId: id,
        name: name.trim(),
        freightType: 'RATE_CARD',
        calculationMethod: unit || 'Per Load',
        baseRate: parseFloat(baseRate) || parseFloat(rate) || 0,
        gstTreatment: gst !== undefined ? String(gst) : '10%',
        isActive: status ? status === 'Active' : true,
        transportNiche: category || 'General'
      }
    });

    return sendSuccess(res, {
      id: card.id,
      name: card.name,
      unit: card.calculationMethod,
      baseRate: card.baseRate,
      gst: card.gstTreatment,
      status: card.isActive ? 'Active' : 'Inactive',
      category: card.transportNiche
    }, HTTP_STATUS.CREATED);
  } catch (error) {
    next(error);
  }
};

// Update Rate Card for Customer
exports.updateRateCard = async (req, res, next) => {
  try {
    const { cardId } = req.params;
    const { name, unit, rate, baseRate, category, gst, status } = req.body;

    const existing = await prisma.customerPricingProfile.findUnique({ where: { id: cardId } });
    if (!existing) {
      return sendError(res, { code: ERROR_CODES.NOT_FOUND, message: 'Rate Card not found' }, HTTP_STATUS.NOT_FOUND);
    }

    const card = await prisma.customerPricingProfile.update({
      where: { id: cardId },
      data: {
        name: name ? name.trim() : existing.name,
        calculationMethod: unit || existing.calculationMethod,
        baseRate: (baseRate !== undefined) ? parseFloat(baseRate) : (rate !== undefined ? parseFloat(rate) : existing.baseRate),
        gstTreatment: gst !== undefined ? String(gst) : existing.gstTreatment,
        isActive: status ? status === 'Active' : existing.isActive,
        transportNiche: category || existing.transportNiche
      }
    });

    return sendSuccess(res, {
      id: card.id,
      name: card.name,
      unit: card.calculationMethod,
      baseRate: card.baseRate,
      gst: card.gstTreatment,
      status: card.isActive ? 'Active' : 'Inactive',
      category: card.transportNiche
    });
  } catch (error) {
    next(error);
  }
};

// Delete Rate Card for Customer
exports.deleteRateCard = async (req, res, next) => {
  try {
    const { cardId } = req.params;
    await prisma.customerPricingProfile.delete({ where: { id: cardId } }).catch(() => {});
    return res.status(HTTP_STATUS.NO_CONTENT).send();
  } catch (error) {
    next(error);
  }
};

// --- Helper: Resolve & validate customer ID from URL param ---
const resolveCustomerId = async (rawId, companyId) => {
  if (!rawId) return null;

  // Try direct lookup first
  const directMatch = await prisma.customer.findUnique({ where: { id: rawId } }).catch(() => null);
  if (directMatch) return directMatch.id;

  // If it looks like a local timestamp ID (all digits, > 10 chars) — it was never saved to DB
  if (/^\d{10,}$/.test(rawId)) {
    return null; // Signal: customer ID is a local frontend ID, not a real DB record
  }

  // Last resort: search by companyId scope
  if (companyId) {
    const byCompany = await prisma.customer.findFirst({
      where: { companyId },
      orderBy: { createdAt: 'desc' }
    }).catch(() => null);
    if (byCompany) return byCompany.id;
  }

  return null;
};

// --- DB-Backed Pricing Profiles ---

exports.getPricingProfiles = async (req, res, next) => {
  try {
    const companyId = resolveCompanyId(req);
    const customerId = await resolveCustomerId(req.params.id, companyId);
    if (!customerId) {
      return sendSuccess(res, []); // No customer found → return empty list gracefully
    }
    const data = await prisma.customerPricingProfile.findMany({
      where: { customerId },
      orderBy: { createdAt: 'desc' }
    });
    // Map to frontend expected format (includes all fields for auto-match pricing)
    const mapped = data.map(p => ({
      id: p.id,
      customerId: p.customerId,
      name: p.name || `${p.origin || ''} ➔ ${p.destination || ''}`,
      niche: p.transportNiche || 'General Freight',
      effectiveFrom: p.effectiveFrom || null,
      effectiveTo: p.effectiveTo || null,
      status: p.isActive ? 'Active' : 'Inactive',
      from: p.origin || '',
      to: p.destination || '',
      zone: p.zone || '',
      method: p.calculationMethod || 'Per Load',
      baseRate: p.baseRate || 0,
      minCharge: p.minimumCharge || 0,
      fuelLevy: p.fuelLevyPercent || 0,
      extraPickupCharge: p.extraPickupCharge || 0,
      extraDeliveryCharge: p.extraDeliveryCharge || 0,
      waitingTimeCharge: p.waitingTimeCharge || 0,
      storageCharge: p.storageCharge || 0,
      tolls: p.tollsCharge || 0,
      dgSurcharge: p.dgSurcharge || 0,
      afterHoursCharge: p.afterHoursSurcharge || 0,
      weekendCharge: p.weekendCharge || 0,
      redeliveryCharge: p.redeliveryCharge || 0,
      otherCharges: p.otherCharges || 0,
      gstTreatment: p.gstTreatment || 'Excluding GST (Add 10%)',
      // Legacy fields for backward compatibility
      description: p.name,
      rate: p.baseRate || 0,
      unit: p.calculationMethod || 'Per Load',
      type: p.transportNiche || 'Interstate',
      gstMode: 'EXC_GST'
    }));
    return sendSuccess(res, mapped);
  } catch (error) { next(error); }
};

exports.savePricingProfile = async (req, res, next) => {
  try {
    const {
      id, name, from, to, method, baseRate, fuelLevy, description, rate, unit,
      transportNiche, effectiveFrom, effectiveTo, isActive, zone,
      minCharge, extraPickupCharge, extraDeliveryCharge, waitingTimeCharge, storageCharge,
      tolls, dgSurcharge, afterHoursCharge, weekendCharge, redeliveryCharge,
      cancellationFee, otherCharges, gstTreatment
    } = req.body;
    let result;

    // Resolve & validate customer exists in DB
    const companyId = resolveCompanyId(req);
    const customerId = await resolveCustomerId(req.params.id, companyId);
    if (!customerId) {
      return sendError(res, {
        code: 'CUSTOMER_NOT_FOUND',
        message: `Customer with ID '${req.params.id}' was not found in the database. Please save the customer first before adding pricing rules.`
      }, HTTP_STATUS.BAD_REQUEST);
    }
    
    // Convert from frontend schema
    const dataObj = {
      customerId,
      name: name || description || `${from || 'Any'} ➔ ${to || 'Any'}`,
      transportNiche: transportNiche || null,
      effectiveFrom: effectiveFrom ? new Date(effectiveFrom) : null,
      effectiveTo: effectiveTo ? new Date(effectiveTo) : null,
      isActive: isActive !== undefined ? Boolean(isActive) : true,
      origin: from || null,
      destination: to || null,
      zone: zone || null,
      calculationMethod: method || unit || 'Per Load',
      baseRate: parseFloat(baseRate) || parseFloat(rate) || 0,
      minimumCharge: parseFloat(minCharge) || null,
      fuelLevyPercent: parseFloat(fuelLevy) || 0,
      extraPickupCharge: parseFloat(extraPickupCharge) || null,
      extraDeliveryCharge: parseFloat(extraDeliveryCharge) || null,
      waitingTimeCharge: parseFloat(waitingTimeCharge) || null,
      storageCharge: parseFloat(storageCharge) || null,
      tollsCharge: parseFloat(tolls) || null,
      dgSurcharge: parseFloat(dgSurcharge) || null,
      afterHoursSurcharge: parseFloat(afterHoursCharge) || null,
      redeliveryCharge: parseFloat(redeliveryCharge) || null,
      weekendCharge: parseFloat(weekendCharge) || null,
      cancellationFee: parseFloat(cancellationFee) || null,
      otherCharges: parseFloat(otherCharges) || null,
      gstTreatment: gstTreatment || null
    };

    // If updating an existing rule by its real DB ID
    if (id && !/^\d{10,}$/.test(id) && id.length > 10) {
       result = await prisma.customerPricingProfile.update({
         where: { id },
         data: dataObj
       });
    } else {
       result = await prisma.customerPricingProfile.create({
         data: dataObj
       });
    }
    return sendSuccess(res, result);
  } catch (error) { next(error); }
};

exports.deletePricingProfile = async (req, res, next) => {
  try {
    const profileId = req.params.profileId || req.params.id || req.body?.profileId;
    if (!profileId) {
      return sendError(res, 'Pricing Profile ID is required', HTTP_STATUS.BAD_REQUEST);
    }
    await prisma.customerPricingProfile.deleteMany({ where: { id: profileId } });
    return sendSuccess(res, { message: 'Customer pricing profile deleted successfully' });
  } catch (error) { next(error); }
};


// --- DB-Backed Billing Rules ---

exports.getSurcharges = async (req, res, next) => {
  try {
    const companyId = resolveCompanyId(req);
    const customerId = await resolveCustomerId(req.params.id, companyId);
    if (!customerId) return sendSuccess(res, []);
    const data = await prisma.customerPricingProfile.findMany({
      where: { customerId, isActive: true }
    });
    const surcharges = [];
    data.forEach(p => {
      if (p.freightType === 'SURCHARGE') {
        const rateVal = p.fuelLevyPercent || p.baseRate || p.otherCharges || 0;
        surcharges.push({
          id: p.id,
          description: p.name,
          calculation: p.calculationMethod || '% of Base Rate',
          rate: String(rateVal),
          taxable: true,
          isFromRule: false
        });
      } else {
        if (p.fuelLevyPercent && p.fuelLevyPercent > 0) {
          surcharges.push({ id: `profile_fuel_${p.id}`, description: `Fuel Levy (${p.name || 'Standard'})`, calculation: '% of Base Rate', rate: String(p.fuelLevyPercent), taxable: true, isFromRule: true });
        }
        if (p.tollsCharge && p.tollsCharge > 0) {
          surcharges.push({ id: `profile_tolls_${p.id}`, description: `Tolls Charge (${p.name || 'Standard'})`, calculation: 'Flat Fee ($)', rate: String(p.tollsCharge), taxable: true, isFromRule: true });
        }
        if (p.waitingTimeCharge && p.waitingTimeCharge > 0) {
          surcharges.push({ id: `profile_waiting_${p.id}`, description: `Waiting Time Charge (${p.name || 'Standard'})`, calculation: 'Flat Fee ($)', rate: String(p.waitingTimeCharge), taxable: true, isFromRule: true });
        }
        if (p.dgSurcharge && p.dgSurcharge > 0) {
          surcharges.push({ id: `profile_dg_${p.id}`, description: `DG Surcharge (${p.name || 'Standard'})`, calculation: 'Flat Fee ($)', rate: String(p.dgSurcharge), taxable: true, isFromRule: true });
        }
        if (p.extraPickupCharge && p.extraPickupCharge > 0) {
          surcharges.push({ id: `profile_pickup_${p.id}`, description: `Extra Pickup Charge (${p.name || 'Standard'})`, calculation: 'Flat Fee ($)', rate: String(p.extraPickupCharge), taxable: true, isFromRule: true });
        }
        if (p.extraDeliveryCharge && p.extraDeliveryCharge > 0) {
          surcharges.push({ id: `profile_delivery_${p.id}`, description: `Extra Delivery Charge (${p.name || 'Standard'})`, calculation: 'Flat Fee ($)', rate: String(p.extraDeliveryCharge), taxable: true, isFromRule: true });
        }
        if (p.storageCharge && p.storageCharge > 0) {
          surcharges.push({ id: `profile_storage_${p.id}`, description: `Storage Charge (${p.name || 'Standard'})`, calculation: 'Flat Fee ($)', rate: String(p.storageCharge), taxable: true, isFromRule: true });
        }
        if (p.afterHoursSurcharge && p.afterHoursSurcharge > 0) {
          surcharges.push({ id: `profile_afterhours_${p.id}`, description: `After Hours Surcharge (${p.name || 'Standard'})`, calculation: 'Flat Fee ($)', rate: String(p.afterHoursSurcharge), taxable: true, isFromRule: true });
        }
        if (p.redeliveryCharge && p.redeliveryCharge > 0) {
          surcharges.push({ id: `profile_redelivery_${p.id}`, description: `Redelivery Charge (${p.name || 'Standard'})`, calculation: 'Flat Fee ($)', rate: String(p.redeliveryCharge), taxable: true, isFromRule: true });
        }
        if (p.weekendCharge && p.weekendCharge > 0) {
          surcharges.push({ id: `profile_weekend_${p.id}`, description: `Weekend Charge (${p.name || 'Standard'})`, calculation: 'Flat Fee ($)', rate: String(p.weekendCharge), taxable: true, isFromRule: true });
        }
        if (p.cancellationFee && p.cancellationFee > 0) {
          surcharges.push({ id: `profile_cancellation_${p.id}`, description: `Cancellation Fee (${p.name || 'Standard'})`, calculation: 'Flat Fee ($)', rate: String(p.cancellationFee), taxable: true, isFromRule: true });
        }
        if (p.otherCharges && p.otherCharges > 0) {
          surcharges.push({ id: `profile_other_${p.id}`, description: `Other Charges (${p.name || 'Standard'})`, calculation: 'Flat Fee ($)', rate: String(p.otherCharges), taxable: true, isFromRule: true });
        }
      }
    });
    return sendSuccess(res, surcharges);
  } catch (error) { next(error); }
};

exports.saveSurcharge = async (req, res, next) => {
  try {
    const { id, description, calculation, rate, taxable } = req.body;
    const isPercent = (calculation || '').includes('%');
    const numericRate = parseFloat(rate) || 0;
    
    const companyId = resolveCompanyId(req);
    const customerId = await resolveCustomerId(req.params.id, companyId);
    if (!customerId) {
      return sendError(res, {
        code: 'CUSTOMER_NOT_FOUND',
        message: `Customer '${req.params.id}' not found. Save the customer first.`
      }, HTTP_STATUS.BAD_REQUEST);
    }

    let result;
    if (id && !id.startsWith('profile_') && isNaN(Number(id)) === false) {
      try {
        result = await prisma.customerPricingProfile.update({
          where: { id },
          data: {
            name: description || 'Surcharge',
            freightType: 'SURCHARGE',
            calculationMethod: calculation || '% of Base Rate',
            baseRate: isPercent ? 0 : numericRate,
            fuelLevyPercent: isPercent ? numericRate : 0,
            otherCharges: isPercent ? 0 : numericRate,
            isActive: true
          }
        });
      } catch (e) {
        result = null;
      }
    }

    if (!result) {
      result = await prisma.customerPricingProfile.create({
        data: {
          customerId,
          name: description || 'Surcharge',
          freightType: 'SURCHARGE',
          calculationMethod: calculation || '% of Base Rate',
          baseRate: isPercent ? 0 : numericRate,
          fuelLevyPercent: isPercent ? numericRate : 0,
          otherCharges: isPercent ? 0 : numericRate,
          isActive: true
        }
      });
    }

    return sendSuccess(res, {
      id: result.id,
      description: result.name,
      calculation: result.calculationMethod,
      rate: String(numericRate),
      taxable: taxable !== false
    });
  } catch (error) { next(error); }
};

exports.deleteSurcharge = async (req, res, next) => {
  try {
    const surchargeId = req.params.surchargeId || req.body.id || req.body.surchargeId;
    if (surchargeId) {
      try {
        await prisma.customerPricingProfile.delete({ where: { id: surchargeId } });
      } catch (e) {
        await prisma.customerPricingProfile.update({
          where: { id: surchargeId },
          data: { isActive: false }
        }).catch(() => {});
      }
    }
    return sendSuccess(res, { message: 'Surcharge deleted successfully' });
  } catch (error) { next(error); }
};

exports.getBillingRules = async (req, res, next) => {
  try {
    const companyId = resolveCompanyId(req);
    const customerId = await resolveCustomerId(req.params.id, companyId);
    if (!customerId) return sendSuccess(res, []);
    const data = await prisma.customerBillingRule.findMany({
      where: { customerId }
    });
    return sendSuccess(res, data);
  } catch (error) { next(error); }
};

exports.saveBillingRule = async (req, res, next) => {
  try {
    const { 
      id, name, invoiceTrigger, invoiceGrouping, paymentTerms, 
      requiredReferences, requiredDocuments, 
      autoCreateInvoice, autoSendInvoice, approvalRequired,
      podRequired, customerPoRequired, includeJobPhotos, requireManualApproval
    } = req.body;
    let result;

    // Resolve & validate customer
    const companyId = resolveCompanyId(req);
    const customerId = await resolveCustomerId(req.params.id, companyId);
    if (!customerId) {
      return sendError(res, {
        code: 'CUSTOMER_NOT_FOUND',
        message: `Customer with ID '${req.params.id}' was not found. Please save the customer first.`
      }, HTTP_STATUS.BAD_REQUEST);
    }

    const dataObj = {
      customerId,
      name: name || 'Standard Billing Rule',
      invoiceTrigger: invoiceTrigger || 'Delivery completed',
      invoiceGrouping: invoiceGrouping || 'Per load',
      paymentTerms: paymentTerms || 'Due immediately',
      requiredReferences,
      requiredDocuments,
      autoCreateInvoice: autoCreateInvoice !== undefined ? Boolean(autoCreateInvoice) : true,
      ...(autoSendInvoice !== undefined ? {
        autoSendInvoice: typeof autoSendInvoice === 'string'
          ? !['false', '0', ''].includes(autoSendInvoice.trim().toLowerCase())
          : Boolean(autoSendInvoice)
      } : {}),
      approvalRequired: approvalRequired !== undefined ? Boolean(approvalRequired) : Boolean(requireManualApproval),
      requireManualApproval: requireManualApproval !== undefined ? Boolean(requireManualApproval) : Boolean(approvalRequired),
      podRequired: podRequired !== undefined ? Boolean(podRequired) : true,
      customerPoRequired: customerPoRequired !== undefined ? Boolean(customerPoRequired) : false,
      includeJobPhotos: includeJobPhotos !== undefined ? Boolean(includeJobPhotos) : false,
    };

    if (id && id.length > 20) {
       // Update by ID
       result = await prisma.customerBillingRule.update({
         where: { id },
         data: dataObj
       });
    } else {
       // Upsert: if a rule already exists for this customer, update it; otherwise create
       const existing = await prisma.customerBillingRule.findFirst({
         where: { customerId: req.params.id }
       });
       if (existing) {
         result = await prisma.customerBillingRule.update({
           where: { id: existing.id },
           data: dataObj
         });
       } else {
         result = await prisma.customerBillingRule.create({
           data: {
             ...dataObj,
             ...(autoSendInvoice === undefined ? { autoSendInvoice: true } : {})
           }
         });
       }
    }

    // Also sync paymentTerms to Customer model for display
    if (paymentTerms) {
      await prisma.customer.update({
        where: { id: req.params.id },
        data: { billingTerms: paymentTerms }
      }).catch(() => {});
    }

    return sendSuccess(res, result);
  } catch (error) { next(error); }
};



// ============================================================================
// CUSTOMER PORTAL LOGIN (lets a customer log in to see its invoices and request loads)
// A portal login is a User with role CUSTOMER in the same company. It is linked to the
// Customer record by email (see utils/customerScope.js), so the Customer's email is kept
// equal to the login email.
// ============================================================================
const PORTAL_MANAGER_ROLES = ['SUPER_ADMIN', 'COMPANY_ADMIN', 'ACCOUNTS', 'DISPATCHER'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const generateTempPassword = () => {
  const crypto = require('crypto');
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  return Array.from(crypto.randomBytes(10)).map(b => chars[b % chars.length]).join('');
};

const findTenantCustomer = async (req, id) => {
  const companyId = getEffectiveCompanyId(req);
  const where = { id };
  if (req.user?.role !== 'SUPER_ADMIN') {
    if (!companyId) return null;
    where.companyId = companyId;
  }
  return prisma.customer.findFirst({ where });
};

// The portal user currently linked to this customer (same company, role CUSTOMER, same email)
const findPortalUser = async (customer) => {
  if (!customer?.email) return null;
  return prisma.user.findFirst({
    where: { email: String(customer.email).trim().toLowerCase(), role: 'CUSTOMER', companyId: customer.companyId },
    select: { id: true, email: true, name: true, status: true, createdAt: true }
  });
};

/**
 * Creates or updates the portal login for a customer.
 * @returns {{ user, temporaryPassword|null, created:boolean }}
 * @throws {{ status, code, message }}
 */
const upsertPortalLogin = async ({ customer, email, password, name }) => {
  const bcrypt = require('bcryptjs');
  const cleanEmail = String(email || customer.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(cleanEmail)) {
    throw { status: HTTP_STATUS.BAD_REQUEST, code: ERROR_CODES.VALIDATION_ERROR, message: 'Enter a valid login email for the customer.' };
  }
  const rawPassword = password ? String(password).trim() : '';
  if (rawPassword && rawPassword.length < 8) {
    throw { status: HTTP_STATUS.BAD_REQUEST, code: ERROR_CODES.VALIDATION_ERROR, message: 'Password must be at least 8 characters.' };
  }

  // Another customer of the same company must not use this email (the link would be ambiguous)
  const otherCustomer = await prisma.customer.findFirst({
    where: { companyId: customer.companyId, email: cleanEmail, NOT: { id: customer.id } },
    select: { name: true }
  });
  if (otherCustomer) {
    throw { status: HTTP_STATUS.CONFLICT || 409, code: ERROR_CODES.VALIDATION_ERROR, message: `This email is already used by customer '${otherCustomer.name}'.` };
  }

  const existingUser = await prisma.user.findFirst({ where: { email: cleanEmail } });
  if (existingUser && !(existingUser.role === 'CUSTOMER' && existingUser.companyId === customer.companyId)) {
    throw { status: HTTP_STATUS.CONFLICT || 409, code: ERROR_CODES.VALIDATION_ERROR, message: 'This email already belongs to another login (staff, driver or another company). Use a different email.' };
  }

  // If the customer was linked to a different login email before, retire that old login
  const previousEmail = customer.email ? String(customer.email).trim().toLowerCase() : null;
  const temporaryPassword = rawPassword ? null : (existingUser ? null : generateTempPassword());
  const passwordToSet = rawPassword || temporaryPassword;

  const user = await prisma.$transaction(async (tx) => {
    if (previousEmail && previousEmail !== cleanEmail) {
      await tx.user.updateMany({
        where: { email: previousEmail, role: 'CUSTOMER', companyId: customer.companyId },
        data: { status: 'SUSPENDED' }
      });
    }
    await tx.customer.update({ where: { id: customer.id }, data: { email: cleanEmail } });

    if (existingUser) {
      return tx.user.update({
        where: { id: existingUser.id },
        data: {
          status: 'ACTIVE',
          name: name || existingUser.name || customer.name,
          ...(passwordToSet ? { password: await bcrypt.hash(passwordToSet, 10) } : {})
        },
        select: { id: true, email: true, name: true, status: true }
      });
    }
    return tx.user.create({
      data: {
        email: cleanEmail,
        name: name || customer.contactName || customer.name,
        password: await bcrypt.hash(passwordToSet, 10),
        role: 'CUSTOMER',
        status: 'ACTIVE',
        companyId: customer.companyId
      },
      select: { id: true, email: true, name: true, status: true }
    });
  });

  return { user, temporaryPassword, created: !existingUser };
};
exports.upsertPortalLogin = upsertPortalLogin;

const requirePortalManager = (req, res) => {
  if (PORTAL_MANAGER_ROLES.includes(String(req.user?.role || '').toUpperCase())) return true;
  sendError(res, { code: ERROR_CODES.UNAUTHORIZED_ACCESS, message: 'Only company staff can manage customer portal logins.' }, HTTP_STATUS.FORBIDDEN);
  return false;
};

// GET /company-admin/customers/:id/portal-access
exports.getPortalAccess = async (req, res, next) => {
  try {
    if (!requirePortalManager(req, res)) return;
    const customer = await findTenantCustomer(req, req.params.id);
    if (!customer) return sendError(res, { code: ERROR_CODES.NOT_FOUND, message: 'Customer not found' }, HTTP_STATUS.NOT_FOUND);
    const user = await findPortalUser(customer);
    return sendSuccess(res, {
      enabled: !!user && user.status === 'ACTIVE',
      email: user?.email || customer.email || null,
      status: user?.status || 'NONE',
      createdAt: user?.createdAt || null
    });
  } catch (error) { next(error); }
};

// POST /company-admin/customers/:id/portal-access  { email, password? }  (create, re-enable or reset password)
exports.savePortalAccess = async (req, res, next) => {
  try {
    if (!requirePortalManager(req, res)) return;
    const customer = await findTenantCustomer(req, req.params.id);
    if (!customer) return sendError(res, { code: ERROR_CODES.NOT_FOUND, message: 'Customer not found' }, HTTP_STATUS.NOT_FOUND);
    const { email, password, name, resetPassword } = req.body || {};
    // resetPassword without an explicit password: generate one and hand it back once
    const generatedPassword = (!password && resetPassword) ? generateTempPassword() : null;
    const result = await upsertPortalLogin({
      customer,
      email,
      password: password || generatedPassword || '',
      name
    }).catch(err => { if (err && err.status) return { error: err }; throw err; });
    if (result.error) return sendError(res, { code: result.error.code, message: result.error.message }, result.error.status);

    const temporaryPassword = generatedPassword || result.temporaryPassword;
    return sendSuccess(res, {
      enabled: true,
      email: result.user.email,
      status: result.user.status,
      created: result.created,
      temporaryPassword
    }, result.created ? HTTP_STATUS.CREATED : HTTP_STATUS.OK);
  } catch (error) { next(error); }
};

// DELETE /company-admin/customers/:id/portal-access  (disable login; data is kept)
exports.disablePortalAccess = async (req, res, next) => {
  try {
    if (!requirePortalManager(req, res)) return;
    const customer = await findTenantCustomer(req, req.params.id);
    if (!customer) return sendError(res, { code: ERROR_CODES.NOT_FOUND, message: 'Customer not found' }, HTTP_STATUS.NOT_FOUND);
    const user = await findPortalUser(customer);
    if (user) {
      await prisma.user.update({ where: { id: user.id }, data: { status: 'SUSPENDED' } });
    }
    return sendSuccess(res, { enabled: false, email: user?.email || customer.email || null, status: user ? 'SUSPENDED' : 'NONE' });
  } catch (error) { next(error); }
};
