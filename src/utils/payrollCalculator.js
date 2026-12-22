const prisma = require('./prismaClient');
const {
  calculateHourlyDriverPay,
  calculatePerKmDriverPay,
  calculatePerLoadDriverPay,
  calculateAtoPaygTax
} = require('./driverPayCalculator');

/**
 * Calculate dynamic earnings and deductions for a driver based on:
 * - payType: "Hourly" | "Per Load" | "Per Km"
 * - payRate: number ($/hr, $/load, or $/km)
 * - Time period (startDate, endDate)
 */
async function calculateDriverPay({ driver, startDate, endDate, companyId }) {
  if (!driver) return null;

  const payType = (driver.payType || 'Hourly').trim();
  const rawRate = parseFloat(driver.payRate) || 0;
  const normalizedType = payType.toLowerCase();

  const start = startDate ? new Date(startDate) : new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
  const end = endDate ? new Date(endDate) : new Date();

  // 1. Fetch Timesheets in date range for this driver
  let workMinutes = 0;
  try {
    let timesheets = await prisma.timesheet.findMany({
      where: {
        driverId: driver.id,
        OR: [
          { date: { gte: start, lte: end } },
          { createdAt: { gte: start, lte: end } },
          { clockInAt: { gte: start, lte: end } }
        ]
      },
      select: { workMinutes: true, totalMinutes: true, status: true, clockInAt: true, clockOutAt: true, breakMinutes: true }
    });

    if (!timesheets || timesheets.length === 0) {
      timesheets = await prisma.timesheet.findMany({
        where: { driverId: driver.id },
        select: { workMinutes: true, totalMinutes: true, status: true, clockInAt: true, clockOutAt: true, breakMinutes: true },
        orderBy: { createdAt: 'desc' },
        take: 30
      }).catch(() => []);
    }

    workMinutes = timesheets.reduce((acc, t) => {
      if (t.workMinutes && t.workMinutes > 0) {
        return acc + t.workMinutes;
      }
      if (t.clockInAt && t.clockOutAt) {
        const diffMs = new Date(t.clockOutAt).getTime() - new Date(t.clockInAt).getTime();
        const diffMins = Math.max(0, diffMs / 60000);
        const actualWorkMins = Math.max(0, diffMins - (t.breakMinutes || 0));
        return acc + actualWorkMins;
      }
      return acc + (t.totalMinutes || 0);
    }, 0);
  } catch (err) {
    console.warn('Could not fetch driver timesheets for pay calculation:', err?.message);
  }
  let hoursWorked = Math.round((workMinutes / 60) * 100) / 100;

  // 2. Fetch Loads in date range for this driver
  let completedLoadsCount = 0;
  let activeLoadsCount = 0;
  let totalKmDriven = 0;
  let loads = [];

  try {
    const driverOrConditions = [
      { driverId: driver.id },
      ...(driver.userId ? [{ driver: { userId: driver.userId } }] : []),
      ...(driver.email ? [{ driver: { email: driver.email } }] : []),
      ...(driver.driverCode ? [{ driver: { driverCode: driver.driverCode } }] : [])
    ];

    loads = await prisma.load.findMany({
      where: { OR: driverOrConditions },
      select: { id: true, status: true, notes: true, createdAt: true, stops: { select: { type: true, address: true } }, truck: { select: { odometerKm: true } } }
    });

    // Removed fallback that queried by companyId.

    completedLoadsCount = loads.filter(l => ['DELIVERED', 'COMPLETED', 'CLOSED'].includes(l.status)).length;
    activeLoadsCount = loads.filter(l => ['IN_TRANSIT', 'ASSIGNED', 'DISPATCHED'].includes(l.status)).length;
    
    // Total KMs driven from loads
    totalKmDriven = completedLoadsCount * 650;
    if (activeLoadsCount > 0) {
      totalKmDriven += activeLoadsCount * 250;
    }

    // If timesheets did not record minutes, extract actual recorded paid hours from loads
    if (workMinutes === 0 && Array.isArray(loads)) {
      loads.forEach(l => {
        if (l.notes && typeof l.notes === 'string') {
          const matchHours = l.notes.match(/\[LOAD_PAID_HOURS:([0-9.]+)\]/);
          if (matchHours && matchHours[1]) {
            workMinutes += Math.round(parseFloat(matchHours[1]) * 60);
          }
        }
      });
      hoursWorked = Math.round((workMinutes / 60) * 100) / 100;
    }
  } catch (err) {
    console.warn('Could not fetch driver loads for pay calculation:', err?.message);
  }

  // Parse load pay schedule if present
  let scheduleRates = {};
  let defaultScheduleRate = 0;
  if (driver?.loadPaySchedule) {
    try {
      const parsed = typeof driver.loadPaySchedule === 'string' ? JSON.parse(driver.loadPaySchedule) : driver.loadPaySchedule;
      if (Array.isArray(parsed)) {
        parsed.forEach(item => {
          if (item.amount && parseFloat(item.amount) > 0) {
            const destKey = (item.deliveryLocation || '').trim().toLowerCase();
            if (destKey) scheduleRates[destKey] = parseFloat(item.amount);
            if (item.isSelected || defaultScheduleRate === 0) defaultScheduleRate = parseFloat(item.amount);
          }
        });
      }
    } catch (e) {}
  }

  let basePay = 0;
  let loadAllowance = 0;
  let distanceAllow = 0;
  let otherAllowance = 0;
  let bonuses = 0;

  let overtimePay = 0;
  let paygTax = 0;
  let superAmount = 0;

  // Filter delivered loads
  let targetLoads = loads.filter(l => ['DELIVERED', 'COMPLETED', 'CLOSED'].includes(l.status));
  if (targetLoads.length === 0 && loads.length > 0) {
    targetLoads = loads;
  }

  // Calculate per-load pay: every delivered load earns its own pay (same as payroll crediting),
  // not just the latest one.
  let totalLoadAmount = 0;
  const deliveredForPay = targetLoads.filter(l => ['DELIVERED', 'COMPLETED', 'CLOSED'].includes(l.status));
  for (const l of deliveredForPay) {
    const calcRes = calculatePerLoadDriverPay({ load: l, driverRate: rawRate, driver });
    totalLoadAmount += (calcRes.grossPay || 0);
  }
  totalLoadAmount = Math.round(totalLoadAmount * 100) / 100;

  // Only use schedule rate as fallback if there are actual completed loads
  if (totalLoadAmount <= 0 && defaultScheduleRate > 0 && completedLoadsCount > 0) {
    totalLoadAmount = defaultScheduleRate;
  }

  // Same pay-type rules as payroll crediting (autoCreditDriverPayroll):
  // "hour" = hourly, "km" = per km, anything else (Per Load, Flat rate, ...) = per load.
  const isKmType = normalizedType.includes('km') || normalizedType.includes('kilometre');
  const isHourlyType = normalizedType.includes('hour');
  if (!isKmType && !isHourlyType) {
    // === PER LOAD / FLAT RATE ===
    // Only calculate pay if driver has actual completed loads
    if (completedLoadsCount > 0) {
      loadAllowance = Math.round(totalLoadAmount * 100) / 100;
      basePay = 0; // pay is in loadAllowance; setting basePay too counted it twice in gross
    }
    // If no loads completed yet, pay stays at $0.00
  } else if (isKmType) {
    // === PER KM ===
    const calc = calculatePerKmDriverPay({ distanceKm: totalKmDriven, perKmRate: rawRate });
    distanceAllow = calc.grossPay;
    basePay = distanceAllow;
  } else {
    // === HOURLY (Default) ===
    if (hoursWorked > 0) {
      const calc = calculateHourlyDriverPay({
        hoursWorked,
        hourlyRate: rawRate,
        applyOvertime: !!(driver.enableOvertime || driver.applyOvertime),
        ordinaryHoursPerDay: driver.ordinaryHoursPerDay,
        overtimeStartsAfter: driver.overtimeStartsAfter,
        overtimeRate: driver.overtimeRate,
        overtimeMultiplier: driver.overtimeMultiplier,
        superPercentage: driver.superPercentage,
        taxFreeThreshold: driver.taxFreeThreshold,
        studyLoanDebt: driver.studyLoanDebt,
        residencyStatus: driver.residencyStatus
      });
      basePay = calc.ordinaryPay || calc.grossPay;
      overtimePay = calc.overtimePay || 0;
      paygTax = calc.paygTax || 0;
      superAmount = calc.superContribution || 0;
    } else {
      basePay = 0;
    }
    loadAllowance = 0;
  }

  // Compute Totals: Gross Earnings & Net Pay
  if (loadAllowance > 0 && hoursWorked === 0) {
    basePay = 0;
  }
  let grossEarnings = Math.round((basePay + overtimePay + loadAllowance + distanceAllow + otherAllowance + bonuses) * 100) / 100;

  // Ordinary Time Earnings (OTE) eligible for statutory Super Guarantee (ATO SGR 2009/2)
  // Overtime pay and non-OTE expense reimbursements are excluded from Super calculations.
  const eligibleOteEarnings = Math.max(0, Math.round((basePay + loadAllowance + distanceAllow + bonuses) * 100) / 100);

  if (paygTax === 0 && driver) {
    paygTax = calculateAtoPaygTax({
      grossWeeklyPay: grossEarnings,
      taxFreeThreshold: driver.taxFreeThreshold,
      studyLoanDebt: driver.studyLoanDebt,
      residencyStatus: driver.residencyStatus
    });
  }

  const superRate = parseFloat(driver?.superPercentage) || 11.5;
  if (superAmount === 0 && driver) {
    superAmount = Math.round((eligibleOteEarnings * (superRate / 100)) * 100) / 100;
  }

  const totalDeductions = paygTax;
  const netPay = Math.round(Math.max(0, grossEarnings - paygTax) * 100) / 100;

  return {
    payType,
    payRate: rawRate,
    units: {
      hoursWorked,
      completedLoadsCount,
      activeLoadsCount,
      totalKmDriven
    },
    basePay,
    overtimePay,
    loadAllowance,
    distanceAllow,
    otherAllowance,
    bonuses,
    eligibleOteEarnings,
    grossEarnings,
    paygTax,
    superPercentage: superRate,
    superAmount,
    employerSuperContribution: superAmount,
    totalDeductions,
    netPay,
    formatted: {
      basePay: `$${basePay.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      overtimePay: `$${overtimePay.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      loadAllowance: `$${loadAllowance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      distanceAllowance: `$${distanceAllow.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      eligibleOteEarnings: `$${eligibleOteEarnings.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      grossEarnings: `$${grossEarnings.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      paygTax: `$${paygTax.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      superAmount: `$${superAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      totalDeductions: `$${totalDeductions.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      netPay: `$${netPay.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    }
  };
}

module.exports = {
  calculateDriverPay
};
