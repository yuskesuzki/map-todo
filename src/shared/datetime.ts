function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * Formats a Date into local `YYYY-MM-DDTHH:mm` for `<input type="datetime-local">`.
 */
export function getLocalDateTimeInputValue(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = pad2(date.getMonth() + 1);
  const day = pad2(date.getDate());
  const hours = pad2(date.getHours());
  const minutes = pad2(date.getMinutes());
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

/**
 * Normalizes a stored dialog datetime (`YYYY-MM-DDTHH:mm` or ISO string) for `<input type="datetime-local">`.
 */
export function toDateTimeInputValue(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
    return value;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return getLocalDateTimeInputValue();
  }
  return getLocalDateTimeInputValue(parsed);
}

/**
 * Formats a prefecture dialog datetime (`YYYY-MM-DDTHH:mm` or ISO string) as `YYYY/MM/DD HH:mm`
 * without unintended timezone shifts for local-datetime strings.
 */
export function formatDialogDateTime(value: string): string {
  const localMatch = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (localMatch && !value.endsWith('Z') && !/[+-]\d{2}:\d{2}$/.test(value)) {
    const [, year, month, day, hours, minutes] = localMatch;
    return `${year}/${month}/${day} ${hours}:${minutes}`;
  }
  return formatProjectTimestamp(value);
}

/**
 * Formats an ISO timestamp in `ja-JP` local time (`YYYY/MM/DD HH:mm`).
 */
export function formatProjectTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat('ja-JP', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

const DATE_STRING_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Checks whether a string is a valid calendar date in `YYYY-MM-DD` format.
 */
export function isValidDateString(value: string): boolean {
  const match = DATE_STRING_PATTERN.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Returns the calendar day difference from `now`'s local date to `targetDate` (`YYYY-MM-DD`).
 * Positive = days remaining, 0 = today, negative = days overdue.
 */
export function getDaysUntilTargetDate(
  targetDate: string,
  now: Date = new Date()
): number | null {
  const match = DATE_STRING_PATTERN.exec(targetDate);
  if (!match || !isValidDateString(targetDate)) {
    return null;
  }
  const targetUtc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((targetUtc - todayUtc) / 86_400_000);
}

/**
 * Formats a `YYYY-MM-DD` date string as `YYYY/MM/DD`.
 */
export function formatTargetDate(targetDate: string): string {
  const match = DATE_STRING_PATTERN.exec(targetDate);
  if (!match) {
    return targetDate;
  }
  return `${match[1]}/${match[2]}/${match[3]}`;
}

/**
 * Formats a day difference into a countdown label (e.g. `あと5日`, `あと0日（今日）`, `-3日`).
 */
export function formatCountdownLabel(diffDays: number): string {
  if (diffDays > 0) {
    return `あと${diffDays}日`;
  }
  if (diffDays === 0) {
    return 'あと0日（今日）';
  }
  return `${diffDays}日`;
}
