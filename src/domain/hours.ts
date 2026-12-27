const IST_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function isEnforceHoursEnabled(): boolean {
  return process.env.ENFORCE_HOURS?.trim().toLowerCase() === "true";
}

function parseTimeToMinutes(hhmm: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export function getIstMinutesSinceMidnight(now: Date): number {
  const parts = IST_FORMATTER.formatToParts(now);
  const rawHour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  // Some runtimes emit "24" for midnight with hour12: false
  const hour = rawHour === 24 ? 0 : rawHour;
  return hour * 60 + minute;
}

/**
 * Checks whether `now` (evaluated in IST / Asia/Kolkata) lies inside `openHours` ("HH:MM-HH:MM").
 * Correctly handles overnight windows such as "18:00-02:00".
 * Malformed openHours fail closed (returns false).
 */
export function isWithinOpenHours(openHours: string, now: Date = new Date()): boolean {
  const segments = openHours.split("-");
  if (segments.length !== 2) return false;
  const start = parseTimeToMinutes(segments[0] ?? "");
  const end = parseTimeToMinutes(segments[1] ?? "");
  if (start === null || end === null) return false;
  if (start === end) return true; // 24-hour window

  const current = getIstMinutesSinceMidnight(now);
  if (start < end) {
    return current >= start && current < end;
  }
  // Overnight window (e.g. 18:00-02:00)
  return current >= start || current < end;
}

export interface AvailabilityResult {
  accepting_orders: boolean;
  blocked_reason: "RESTAURANT_CLOSED" | "OUTSIDE_OPEN_HOURS" | null;
}

/**
 * `is_open: false` ALWAYS blocks orders.
 * `open_hours` is enforced ONLY when `enforceHours` is true (env `ENFORCE_HOURS=true`, default false).
 */
export function checkRestaurantAvailability(
  restaurant: { is_open: boolean; open_hours: string },
  options?: { now?: Date; enforceHours?: boolean },
): AvailabilityResult {
  if (!restaurant.is_open) {
    return { accepting_orders: false, blocked_reason: "RESTAURANT_CLOSED" };
  }
  const enforceHours = options?.enforceHours ?? isEnforceHoursEnabled();
  if (enforceHours && !isWithinOpenHours(restaurant.open_hours, options?.now ?? new Date())) {
    return { accepting_orders: false, blocked_reason: "OUTSIDE_OPEN_HOURS" };
  }
  return { accepting_orders: true, blocked_reason: null };
}
