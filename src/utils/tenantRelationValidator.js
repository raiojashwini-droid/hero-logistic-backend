const prisma = require('./prismaClient');

/**
 * Validates that all load relation IDs (customer, driver, truck, trailer,
 * billedCustomerIds, and item-level customerId) belong to the given companyId.
 * Returns { valid: true } or { valid: false, message }.
 */
async function validateLoadRelationTenancy({
  companyId,
  customerId,
  driverId,
  truckId,
  trailerId,
  billedCustomerIds = [],
  items = []
}) {
  if (!companyId) return { valid: true };

  if (customerId) {
    const c = await prisma.customer.findFirst({ where: { id: customerId, companyId }, select: { id: true } });
    if (!c) return { valid: false, message: 'Selected driver/truck/customer does not belong to your company.' };
  }

  if (driverId) {
    const d = await prisma.driver.findFirst({ where: { id: driverId, companyId }, select: { id: true } });
    if (!d) return { valid: false, message: 'Selected driver/truck/customer does not belong to your company.' };
  }

  if (truckId) {
    const t = await prisma.vehicle.findFirst({ where: { id: truckId, companyId }, select: { id: true } });
    if (!t) return { valid: false, message: 'Selected driver/truck/customer does not belong to your company.' };
  }

  if (trailerId) {
    const tr = await prisma.vehicle.findFirst({ where: { id: trailerId, companyId }, select: { id: true } });
    if (!tr) return { valid: false, message: 'Selected driver/truck/customer does not belong to your company.' };
  }

  const extraCustIds = Array.from(new Set([
    ...(Array.isArray(billedCustomerIds) ? billedCustomerIds : []),
    ...(Array.isArray(items) ? items.map(i => i?.customerId) : [])
  ].filter(id => id && typeof id === 'string' && id.length > 5)));

  if (extraCustIds.length > 0) {
    const matched = await prisma.customer.findMany({
      where: { id: { in: extraCustIds }, companyId },
      select: { id: true }
    });
    if (matched.length !== extraCustIds.length) {
      return { valid: false, message: 'Selected driver/truck/customer does not belong to your company.' };
    }
  }

  return { valid: true };
}

module.exports = { validateLoadRelationTenancy };
