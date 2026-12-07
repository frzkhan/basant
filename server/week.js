// Weekly leaderboards start on Monday 00:00 UTC.
export function weekStart(now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  return d.getTime() - day * 86400000;
}
