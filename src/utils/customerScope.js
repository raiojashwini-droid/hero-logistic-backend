/**
 * Customer portal data separation.
 *
 * A CUSTOMER-role user is linked to a Customer record (same company) by email:
 * the user's login email must match the Customer's email. When a link exists, the
 * customer portal only sees that customer's loads and invoices.
 *
 * When no Customer record matches, this returns null and the portal behaves as before,
 * so existing customer logins keep working. To separate a customer's data, set the
 * Customer record's email to the portal user's login email.
 */
const prisma = require('./prismaClient');

async function getCustomerScopeId(req) {
  if (String(req.user?.role || '').toUpperCase() !== 'CUSTOMER') return null;
  if (req._customerScopeResolved) return req._customerScopeId;

  let customerId = null;
  try {
    const userId = req.user?.userId || req.user?.id;
    const companyId = req.tenantId || req.user?.companyId || null;
    const user = userId ? await prisma.user.findUnique({ where: { id: userId }, select: { email: true, companyId: true } }) : null;
    const email = String(user?.email || req.user?.email || '').trim();
    const scopeCompanyId = user?.companyId || companyId;
    if (email && scopeCompanyId) {
      const customer = await prisma.customer.findFirst({
        where: { companyId: scopeCompanyId, email },
        select: { id: true },
        orderBy: { createdAt: 'asc' }
      });
      customerId = customer?.id || null;
    }
  } catch (err) {
    console.warn('getCustomerScopeId:', err?.message || err);
    customerId = null;
  }

  req._customerScopeResolved = true;
  req._customerScopeId = customerId;
  return customerId;
}

module.exports = { getCustomerScopeId };
