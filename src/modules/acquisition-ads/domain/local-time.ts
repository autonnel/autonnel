const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(tz, f);
  }
  return f;
}

function offsetMs(utcMs: number, tz: string): number {
  const p: Record<string, number> = {};
  for (const part of formatter(tz).formatToParts(new Date(utcMs))) {
    if (part.type !== 'literal') p[part.type] = Number(part.value);
  }
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wall - Math.floor(utcMs / 1000) * 1000;
}

const DAY_MS = 24 * 3600 * 1000;

export function localHourToUtc(date: string, hour: number, tz: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const wall = Date.UTC(y, m - 1, d, hour);
  const candidates = [...new Set([offsetMs(wall - DAY_MS, tz), offsetMs(wall + DAY_MS, tz)])].map((o) => ({
    utc: wall - o,
    offset: o,
  }));
  const valid = candidates.filter((c) => offsetMs(c.utc, tz) === c.offset).map((c) => c.utc);
  if (valid.length > 0) return new Date(Math.min(...valid));
  return new Date(Math.max(...candidates.map((c) => c.utc)));
}

export function localDayStartUtc(date: string, tz: string): Date {
  return localHourToUtc(date, 0, tz);
}
