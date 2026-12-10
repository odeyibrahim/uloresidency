// Refund rules. The schedule lives in content/site.json (editable in /admin.html); the numbers here only do the arithmetic.
export const DEFAULT_TIERS = [{ days: 7, percent: 100 }, { days: 3, percent: 50 }, { days: 0, percent: 0 }];

export const lagosToday = (now = Date.now()) => new Date(now + 36e5).toISOString().slice(0, 10);   // Lagos is UTC+1, no daylight saving
export const daysUntil = (checkin, now = Date.now()) => Math.round((Date.parse(checkin) - Date.parse(lagosToday(now))) / 864e5);

export function refundFor({ checkin, amountKobo, tiers, now }) {
  const t = [...(Array.isArray(tiers) && tiers.length ? tiers : DEFAULT_TIERS)].sort((a, b) => b.days - a.days);
  const days = daysUntil(checkin, now);
  const tier = t.find(x => days >= x.days) || t[t.length - 1];
  return { days, percent: tier.percent, refundKobo: Math.round(Number(amountKobo) * tier.percent / 100) };
}

// Plain-English lines for the policy page, e.g. "3 to 6 days before check-in: 50% refund"
export function tierLines(tiers) {
  const t = [...tiers].sort((a, b) => b.days - a.days);
  const pct = p => (p === 100 ? 'Full refund (100%)' : p === 0 ? 'No refund' : `${p}% refund`);
  return t.map((x, i) => {
    if (i === 0) return x.days > 0 ? `${x.days} or more days before check-in: ${pct(x.percent)}` : `Any time before check-in: ${pct(x.percent)}`;
    const hi = t[i - 1].days - 1;
    if (x.days === 0) return `Less than ${t[i - 1].days} days before check-in, or no-show: ${pct(x.percent)}`;
    return `${x.days}${hi > x.days ? ' to ' + hi : ''} day${hi > x.days || x.days > 1 ? 's' : ''} before check-in: ${pct(x.percent)}`;
  });
}
