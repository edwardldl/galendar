const partsFor = (date: Date, timeZone: string) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  return Object.fromEntries(
    parts
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value])
  ) as Record<string, string>;
};

const timezoneOffset = (date: Date, timeZone: string) => {
  const parts = partsFor(date, timeZone);
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second)
  );
  return asUtc - date.getTime();
};

/** Converts a wall-clock time at an observing site into its UTC instant. */
export const zonedDateTimeToUtc = (
  dateKey: string,
  timeZone: string,
  hour = 0,
  minute = 0
): Date => {
  const [year, month, day] = dateKey.split("-").map(Number);
  const wallClockAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  let utc = new Date(wallClockAsUtc - timezoneOffset(new Date(wallClockAsUtc), timeZone));

  // Re-evaluate once so daylight-saving transitions use the offset at the target instant.
  utc = new Date(wallClockAsUtc - timezoneOffset(utc, timeZone));
  return utc;
};

export const addDays = (dateKey: string, amount: number): string => {
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + amount));
  return date.toISOString().slice(0, 10);
};

export const dateKeyInTimeZone = (date: Date, timeZone: string): string => {
  const parts = partsFor(date, timeZone);
  return `${parts.year}-${parts.month}-${parts.day}`;
};

export const weatherTimeKey = (date: Date, timeZone: string): string => {
  const parts = partsFor(date, timeZone);
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:00`;
};

export const formatSiteTime = (date: Date | null, timeZone: string): string => {
  if (!date) return "—";
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
};

export const formatSiteDate = (dateKey: string, timeZone: string): string =>
  new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(zonedDateTimeToUtc(dateKey, timeZone, 12));

export const formatMonth = (monthKey: string, timeZone: string): string =>
  new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "long",
    year: "numeric",
  }).format(zonedDateTimeToUtc(`${monthKey}-01`, timeZone, 12));
