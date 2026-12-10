import type {
  BirthdayCelebration,
  BirthdayPresentation,
  Employee,
} from "@/types";

export const OFFICE_TIME_ZONE = "America/Santo_Domingo";
export const OFFICE_LOCALE = "es-DO";

export const MONTH_NAMES = [
  "Enero",
  "Febrero",
  "Marzo",
  "Abril",
  "Mayo",
  "Junio",
  "Julio",
  "Agosto",
  "Septiembre",
  "Octubre",
  "Noviembre",
  "Diciembre",
] as const;

export function formatCountdown(closesAtIso: string): {
  text: string;
  expired: boolean;
} {
  const remainingMs = new Date(closesAtIso).getTime() - Date.now();
  if (remainingMs <= 0) return { text: "00:00 (Tiempo cumplido)", expired: true };
  const totalSec = Math.floor(remainingMs / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return {
    text: `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`,
    expired: false,
  };
}

export function formatCalendarDate(
  date: string,
  options: Intl.DateTimeFormatOptions = {},
) {
  return new Intl.DateTimeFormat(OFFICE_LOCALE, {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
    ...options,
  }).format(new Date(`${date}T12:00:00Z`));
}

export function formatEventDate(date: string) {
  return formatOfficeDate(date, {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

export function formatTime(date: string) {
  return formatOfficeDate(date, {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

/** Formats an instant using the office clock, independently of the device or server. */
export function formatOfficeDate(
  date: string | Date,
  options: Intl.DateTimeFormatOptions = {},
) {
  return new Intl.DateTimeFormat(OFFICE_LOCALE, {
    ...options,
    timeZone: OFFICE_TIME_ZONE,
  }).format(new Date(date));
}

/** Converts a stored instant to the office wall clock expected by datetime-local. */
export function formatOfficeDateTimeInput(date: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: OFFICE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(date));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

/** Dominican office wall times use UTC-4, without daylight saving changes. */
export function officeDateTimeToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const date = new Date(`${value}:00-04:00`);
  if (!Number.isFinite(date.getTime())) return null;
  const iso = date.toISOString();
  // Reject normalized invalid dates such as February 30 or 24:00.
  return formatOfficeDateTimeInput(iso) === value ? iso : null;
}

/** February 29 birthdays recur on the next actual February 29, never an invented date. */
function nextOccurrence(employee: Employee, referenceDate: string): string {
  const { day, month } = employee.birthday;
  if (
    !Number.isInteger(day) ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    throw new RangeError("Día o mes de cumpleaños inválido");
  }
  const firstYear = Number(referenceDate.slice(0, 4));
  for (let year = firstYear; year <= firstYear + 8; year++) {
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) continue;
    const iso = date.toISOString().slice(0, 10);
    if (iso >= referenceDate) return iso;
  }
  throw new RangeError("El cumpleaños no corresponde a una fecha válida");
}

/** Returns exactly one employee. Equal birthdays keep the source list order. */
export function getNextBirthday(
  employees: readonly Employee[],
  celebrations: readonly BirthdayCelebration[],
  referenceDate: string,
): BirthdayPresentation | undefined {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(referenceDate) ||
    !Number.isFinite(Date.parse(`${referenceDate}T12:00:00Z`)) ||
    new Date(`${referenceDate}T12:00:00Z`).toISOString().slice(0, 10) !==
      referenceDate
  ) {
    throw new RangeError("Fecha de referencia inválida");
  }
  const next = employees
    .map((employee) => ({
      employee,
      nextBirthday: nextOccurrence(employee, referenceDate),
    }))
    .sort((a, b) => a.nextBirthday.localeCompare(b.nextBirthday))[0];
  if (!next) return undefined;
  const celebration = celebrations.find(
    (event) =>
      event.employeeId === next.employee.id &&
      new Intl.DateTimeFormat("en", {
        year: "numeric",
        timeZone: OFFICE_TIME_ZONE,
      }).format(new Date(event.startsAt)) === next.nextBirthday.slice(0, 4),
  );
  return { ...next, celebration };
}

/** Returns the upcoming birthdays in chronological order up to the specified limit (or all if omitted). */
export function getUpcomingBirthdays(
  employees: readonly Employee[],
  celebrations: readonly BirthdayCelebration[],
  referenceDate: string,
  limit?: number,
): BirthdayPresentation[] {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(referenceDate) ||
    !Number.isFinite(Date.parse(`${referenceDate}T12:00:00Z`)) ||
    new Date(`${referenceDate}T12:00:00Z`).toISOString().slice(0, 10) !==
      referenceDate
  ) {
    throw new RangeError("Fecha de referencia inválida");
  }
  const occurrences = employees
    .map((employee) => ({
      employee,
      nextBirthday: nextOccurrence(employee, referenceDate),
    }))
    .sort((a, b) => a.nextBirthday.localeCompare(b.nextBirthday));

  const items = typeof limit === "number" ? occurrences.slice(0, limit) : occurrences;

  return items.map((item) => {
    const celebration = celebrations.find(
      (event) =>
        event.employeeId === item.employee.id &&
        new Intl.DateTimeFormat("en", {
          year: "numeric",
          timeZone: OFFICE_TIME_ZONE,
        }).format(new Date(event.startsAt)) === item.nextBirthday.slice(0, 4),
    );
    return { ...item, celebration };
  });
}

/** Resolves date and month in the official office timezone (Dominican Republic). */
export function getOfficeCurrentDate(now = new Date()): {
  todayIso: string;
  currentMonth: number;
  currentYear: number;
} {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: OFFICE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(now);
  const year = Number(parts.find((p) => p.type === "year")?.value);
  const month = Number(parts.find((p) => p.type === "month")?.value);
  const day = Number(parts.find((p) => p.type === "day")?.value);
  const todayIso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { todayIso, currentMonth: month, currentYear: year };
}

/** Filters and sorts active employees who have their birthday in the given month. */
export function getBirthdaysOfMonth(
  employees: readonly Employee[],
  month: number,
): Employee[] {
  return employees
    .filter((e) => e.birthday.month === month)
    .sort((a, b) => a.birthday.day - b.birthday.day);
}

/** Converts a database profile into the presentation Employee model. Returns null if birthday is incomplete. */
export function profileToEmployee(profile: {
  id: string;
  first_name: string;
  last_name: string;
  job_title?: string | null;
  birthday_day?: number | null;
  birthday_month?: number | null;
  avatar_path?: string | null;
}): Employee | null {
  if (
    profile.birthday_day === null ||
    profile.birthday_day === undefined ||
    profile.birthday_month === null ||
    profile.birthday_month === undefined
  ) {
    return null;
  }
  return {
    id: profile.id,
    name: `${profile.first_name} ${profile.last_name}`.trim(),
    role: profile.job_title || "Equipo DIRCOM",
    photo: profile.avatar_path ? `/api/avatars/${profile.id}` : undefined,
    birthday: {
      day: profile.birthday_day,
      month: profile.birthday_month,
    },
  };
}

/** Converts an arbitrary profile row to an Employee model for activities and general lists. */
export function profileToParticipant(p?: {
  id?: string;
  first_name?: string;
  last_name?: string;
  job_title?: string | null;
  avatar_path?: string | null;
} | null): Employee {
  return {
    id: p?.id ?? "unknown",
    name: p?.first_name
      ? `${p.first_name} ${p.last_name ?? ""}`.trim()
      : "Compañero DIRCOM",
    role: p?.job_title || "Equipo DIRCOM",
    photo: p?.avatar_path ? `/api/avatars/${p.id}` : undefined,
    birthday: { day: 1, month: 1 },
  };
}

/** Maps a database celebration row to the presentation BirthdayCelebration model. */
export function celebrationRowToCelebration(row: {
  id: string;
  employee_id: string;
  title: string;
  invitation: string;
  starts_at: string;
  location: string;
  image_url?: string | null;
}): BirthdayCelebration {
  return {
    id: row.id,
    employeeId: row.employee_id,
    title: row.title,
    invitation: row.invitation,
    image: row.image_url || "/images/celebration.jpg",
    startsAt: row.starts_at,
    location: row.location,
  };
}
