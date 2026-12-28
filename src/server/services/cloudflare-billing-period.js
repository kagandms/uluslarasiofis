const DAY_MS = 86_400_000;

/** The renewal day of a month that has fewer days is its last day. */
function startInMonth(year, monthIndex, billingDay) {
    const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
    return Date.UTC(year, monthIndex, Math.min(billingDay, daysInMonth));
}

/**
 * Billing period of the Cloudflare account that contains `now`, in UTC days.
 * @param {unknown} billingDay Worker variable `CLOUDFLARE_BILLING_DAY`, '1' to '31'; anything else means "not set".
 * @param {Date} now
 * @returns {{ start: string, end: string, isBillingDaySet: boolean }} First and last day as `YYYY-MM-DD`. Without a
 *   billing day it is the calendar month.
 */
export function readBillingPeriod(billingDay, now) {
    const isBillingDaySet = /^(?:[1-9]|[12]\d|3[01])$/.test(String(billingDay ?? ''));
    const day = isBillingDaySet ? Number(billingDay) : 1;
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth();
    const offset = startInMonth(year, month, day) <= now.getTime() ? 0 : -1;
    const toIsoDate = (time) => new Date(time).toISOString().slice(0, 10);
    return {
        start: toIsoDate(startInMonth(year, month + offset, day)),
        end: toIsoDate(startInMonth(year, month + offset + 1, day) - DAY_MS),
        isBillingDaySet
    };
}
