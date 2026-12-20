// The scheduler's cron expressions, seen through the simple editor.
//
// The editor can only represent a time of day plus daily / weekdays / weekends.
// Anything else (an agent-written cron such as "15 7 * * 3", or one with a
// day-of-month field) is "custom": the raw expression is preserved verbatim and
// the UI must not silently clamp or rewrite it.

export interface ScheduleView {
  /** "HH:MM" the editor shows; the default for a custom expression. */
  time: string;
  /** daily | weekdays | weekends, or the default for a custom expression. */
  freq: string;
  /** True when the cron cannot be represented exactly by this editor. */
  custom: boolean;
  /** The original expression, present when custom. */
  raw?: string;
}

const pad = (value: number) => String(value).padStart(2, "0");

export function fromCron(cron?: string | null): ScheduleView {
  const raw = (cron || "").trim();
  if (!raw) return { time: "09:00", freq: "daily", custom: false };
  const parts = raw.split(/\s+/);
  if (parts.length !== 5) return { time: "09:00", freq: "daily", custom: true, raw };
  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;
  const minuteOk = /^\d+$/.test(minute) && Number(minute) <= 59;
  const hourOk = /^\d+$/.test(hour) && Number(hour) <= 23;
  const simpleDay =
    dayOfWeek === "*" || dayOfWeek === "1-5" || dayOfWeek === "0,6" || dayOfWeek === "6,0";
  if (!minuteOk || !hourOk || dayOfMonth !== "*" || month !== "*" || !simpleDay) {
    return { time: "09:00", freq: "daily", custom: true, raw };
  }
  const freq = dayOfWeek === "1-5" ? "weekdays" : dayOfWeek === "*" ? "daily" : "weekends";
  return { time: `${pad(Number(hour))}:${pad(Number(minute))}`, freq, custom: false };
}

export function toCron(time: string, freq: string): string {
  const [hour, minute] = (time || "09:00").split(":").map((value) => parseInt(value, 10) || 0);
  const dayOfWeek = freq === "weekdays" ? "1-5" : freq === "weekends" ? "0,6" : "*";
  return `${minute} ${hour} * * ${dayOfWeek}`;
}
