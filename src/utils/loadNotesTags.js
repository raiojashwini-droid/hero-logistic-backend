/**
 * Load notes carry an internal marker `[PAYROLL_CREDITED:<loadId>]` that records that the
 * driver was already paid for the load (see autoCreditDriverPayroll).
 *
 * Screens show notes with internal tags removed, so when a user saves a load the notes come
 * back without the marker. If the marker is lost, the same load is credited again on the next
 * payroll sync (double/triple pay). This helper puts the marker back.
 */
const CREDIT_TAG_RE = /\[PAYROLL_CREDITED:[^\]]+\]/g;

function keepPayrollCreditTag(newNotes, oldNotes) {
  const oldTags = String(oldNotes || '').match(CREDIT_TAG_RE) || [];
  if (oldTags.length === 0) return newNotes;
  let result = newNotes == null ? '' : String(newNotes);
  for (const tag of oldTags) {
    if (!result.includes(tag)) result = `${result} ${tag}`.trim();
  }
  return result;
}

module.exports = { keepPayrollCreditTag };
