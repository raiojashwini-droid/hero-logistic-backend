/**
 * Load billing readiness & approval (company panel → load → Invoices tab).
 * Shows why a delivered load has no invoice yet (customer billing rules: POD, PO, manual approval,
 * trigger, auto-create off) and lets authorised staff approve it, which creates the invoices.
 */
const prisma = require('../utils/prismaClient');
const { sendSuccess, sendError } = require('../utils/apiResponse');
const { HTTP_STATUS, ERROR_CODES } = require('../config/constants');
const { resolveCompanyId } = require('../middlewares/tenantResolver');
const InvoiceService = require('../services/InvoiceService');

const APPROVER_ROLES = ['SUPER_ADMIN', 'COMPANY_ADMIN', 'ACCOUNTS'];
const VIEWER_ROLES = [...APPROVER_ROLES, 'DISPATCHER'];

const findTenantLoad = async (req, idOrRef) => {
  const companyId = resolveCompanyId(req);
  if (!companyId && req.user?.role !== 'SUPER_ADMIN') return null;
  return prisma.load.findFirst({
    where: {
      ...(companyId ? { companyId } : {}),
      OR: [{ id: idOrRef }, { loadRef: idOrRef }]
    },
    select: { id: true }
  });
};

const hasRole = (req, roles) => roles.includes(String(req.user?.role || '').toUpperCase());

// GET /company-admin/loads/:id/billing-readiness
exports.getBillingReadiness = async (req, res, next) => {
  try {
    if (!hasRole(req, VIEWER_ROLES)) {
      return sendError(res, { code: ERROR_CODES.UNAUTHORIZED_ACCESS, message: 'Not allowed.' }, HTTP_STATUS.FORBIDDEN);
    }
    const load = await findTenantLoad(req, req.params.id);
    if (!load) return sendError(res, { code: ERROR_CODES.NOT_FOUND, message: 'Load not found' }, HTTP_STATUS.NOT_FOUND);
    const readiness = await InvoiceService.getBillingReadiness(load.id);
    return sendSuccess(res, { ...readiness, canApprove: hasRole(req, APPROVER_ROLES) });
  } catch (error) { next(error); }
};

// POST /company-admin/loads/:id/billing-approve
exports.approveBilling = async (req, res, next) => {
  try {
    if (!hasRole(req, APPROVER_ROLES)) {
      return sendError(res, { code: ERROR_CODES.UNAUTHORIZED_ACCESS, message: 'Only Company Admin or Accounts can approve invoicing.' }, HTTP_STATUS.FORBIDDEN);
    }
    const load = await findTenantLoad(req, req.params.id);
    if (!load) return sendError(res, { code: ERROR_CODES.NOT_FOUND, message: 'Load not found' }, HTTP_STATUS.NOT_FOUND);

    const result = await InvoiceService.approveAndInvoiceLoad(load.id, { companyId: resolveCompanyId(req) })
      .catch(err => { if (err && err.status) return { error: err }; throw err; });
    if (result.error) {
      return sendError(res, { code: ERROR_CODES.VALIDATION_ERROR, message: result.error.message }, result.error.status);
    }

    await prisma.auditLog.create({
      data: {
        companyId: resolveCompanyId(req) || null,
        action: `LOAD_BILLING_APPROVED - Load: ${load.id}, Invoices: ${result.invoices.map(i => i.invoiceNumber).join(', ') || 'none'}`,
        operator: req.user?.email || req.user?.userId || 'staff',
        ipAddress: req.ip || ''
      }
    }).catch(() => null);

    return sendSuccess(res, {
      invoices: result.invoices.map(i => ({ id: i.id, invoiceNumber: i.invoiceNumber, customerId: i.customerId, amount: i.amount, status: i.status })),
      readiness: result.readiness
    });
  } catch (error) { next(error); }
};
