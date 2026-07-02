// Anchor-relative date math.
//
// The corpus is written in RELATIVE time (dayOffset). At run time we resolve everything against a
// single --anchor date (default: today) so that deadline scenarios stay fresh on every re-run:
// "inspection expires in 2 days" is dayOffset:+2 and always resolves to two days from the anchor.
//
// Live SMTP can't backdate ARRIVAL (Gmail stamps internalDate = now), but we DO set the Date:
// header to the resolved date so thread timelines read correctly, and content dates are computed
// from the same anchor so contracts/deadlines are internally consistent.

export function parseAnchor(input?: string): Date {
  if (!input || input.toLowerCase() === 'today') {
    const now = new Date();
    // Normalize to local midnight so offsets land on clean calendar days.
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }
  const m = input.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw new Error(`--anchor must be YYYY-MM-DD or "today", got "${input}"`);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/** Resolve a beat's dayOffset + "HH:mm" into an absolute Date in local time. */
export function resolveDate(anchor: Date, dayOffset: number, time?: string): Date {
  const d = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() + dayOffset);
  if (time) {
    const [h, min] = time.split(':').map(Number);
    d.setHours(h || 0, min || 0, 0, 0);
  } else {
    // Deterministic-ish spread by offset so same-day beats don't all share a timestamp.
    d.setHours(9 + (Math.abs(dayOffset) % 8), (Math.abs(dayOffset) * 13) % 60, 0, 0);
  }
  return d;
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "July 4, 2026" */
export function humanDate(d: Date): string {
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

/** "Saturday, July 4, 2026" */
export function longDate(d: Date): string {
  return `${WEEKDAYS[d.getDay()]}, ${humanDate(d)}`;
}

/** "07/04/2026" */
export function slashDate(d: Date): string {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${mm}/${dd}/${d.getFullYear()}`;
}

/** RFC 5322 Date: header, e.g. "Fri, 04 Jul 2026 09:30:00 -0500". */
export function rfc2822(d: Date): string {
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()];
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()];
  const pad = (n: number) => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset(); // minutes east of UTC
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  const tz = `${sign}${pad(Math.floor(abs / 60))}${pad(abs % 60)}`;
  return `${wd}, ${pad(d.getDate())} ${mon} ${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${tz}`;
}

/** Whole days between two dates (b - a), by calendar day. */
export function daysBetween(a: Date, b: Date): number {
  const da = new Date(a.getFullYear(), a.getMonth(), a.getDate()).getTime();
  const db = new Date(b.getFullYear(), b.getMonth(), b.getDate()).getTime();
  return Math.round((db - da) / 86_400_000);
}
