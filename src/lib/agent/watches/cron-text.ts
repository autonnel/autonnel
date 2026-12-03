const pad = (n: string) => n.padStart(2, '0');
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const num = /^\d+$/;

export function describeCron(cron: string, timezone: string): string | null {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const [min, hour, dom, mon, dow] = f;
  if (dom !== '*' || mon !== '*') return null;
  if (hour === '*' && dow === '*') {
    const step = /^\*\/(\d+)$/.exec(min);
    if (step) return `Every ${step[1]} minutes`;
    if (num.test(min)) return `Hourly at :${pad(min)}`;
    return null;
  }
  if (!num.test(min) || !num.test(hour) || Number(hour) > 23 || Number(min) > 59) return null;
  const at = `${pad(hour)}:${pad(min)} ${timezone}`;
  if (dow === '*') return `Daily at ${at}`;
  if (num.test(dow) && Number(dow) <= 7) return `Every ${DAYS[Number(dow) % 7]} at ${at}`;
  return null;
}
