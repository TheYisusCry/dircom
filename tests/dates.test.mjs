import test from "node:test";
import assert from "node:assert/strict";
import {
  getNextBirthday,
  getUpcomingBirthdays,
  formatCalendarDate,
  formatEventDate,
  formatTime,
  getOfficeCurrentDate,
  getBirthdaysOfMonth,
  profileToEmployee,
  celebrationRowToCelebration,
  formatCountdown,
  MONTH_NAMES,
  profileToParticipant,
  OFFICE_TIME_ZONE,
  formatOfficeDate,
  formatOfficeDateTimeInput,
  officeDateTimeToIso,
} from "../src/lib/dates.ts";

const employee = (id, day, month) => ({
  id,
  name: id,
  role: "Ejemplo",
  birthday: { day, month },
});
const event = (startsAt = "2026-10-16T17:00:00-04:00") => ({
  id: "event",
  employeeId: "Mía",
  title: "Celebración",
  invitation: "Invitación",
  location: "Oficina",
  startsAt,
});

test("elige un solo cumpleaños próximo, independientemente del orden de origen", () => {
  const result = getNextBirthday(
    [employee("Pedro", 24, 11), employee("Mía", 18, 10)],
    [],
    "2026-10-13",
  );
  assert.equal(result.employee.id, "Mía");
  assert.equal(result.nextBirthday, "2026-10-18");
});

test("getUpcomingBirthdays devuelve los próximos 3 cumpleaños en orden cronológico", () => {
  const emps = [
    employee("Carlos", 10, 12),
    employee("Mía", 18, 10),
    employee("Ana", 5, 1),
    employee("Pedro", 24, 11),
  ];
  const list = getUpcomingBirthdays(emps, [], "2026-10-13", 3);
  assert.equal(list.length, 3);
  assert.equal(list[0].employee.id, "Mía");
  assert.equal(list[0].nextBirthday, "2026-10-18");
  assert.equal(list[1].employee.id, "Pedro");
  assert.equal(list[1].nextBirthday, "2026-11-24");
  assert.equal(list[2].employee.id, "Carlos");
  assert.equal(list[2].nextBirthday, "2026-12-10");
});

test("getUpcomingBirthdays sin límite devuelve todos los cumpleaños ordenados por proximidad", () => {
  const emps = [
    employee("Carlos", 10, 12),
    employee("Mía", 18, 10),
    employee("Ana", 5, 1),
    employee("Pedro", 24, 11),
  ];
  const list = getUpcomingBirthdays(emps, [], "2026-10-13");
  assert.equal(list.length, 4);
  assert.equal(list[0].employee.id, "Mía");
  assert.equal(list[1].employee.id, "Pedro");
  assert.equal(list[2].employee.id, "Carlos");
  assert.equal(list[3].employee.id, "Ana");
});

test("incluye un cumpleaños de hoy y mantiene el orden en un empate", () => {
  const result = getNextBirthday(
    [employee("Mía", 13, 10), employee("Pedro", 13, 10)],
    [],
    "2026-10-13",
  );
  assert.equal(result.employee.id, "Mía");
  assert.equal(result.nextBirthday, "2026-10-13");
});

test("los cumpleaños pasados recurren el siguiente año", () => {
  assert.equal(
    getNextBirthday([employee("Mía", 18, 10)], [], "2026-12-31").nextBirthday,
    "2027-10-18",
  );
});

test("la celebración del 16 no cambia el cumpleaños del 18", () => {
  const result = getNextBirthday(
    [employee("Mía", 18, 10)],
    [event()],
    "2026-10-13",
  );
  assert.equal(result.nextBirthday, "2026-10-18");
  assert.equal(result.celebration.startsAt, "2026-10-16T17:00:00-04:00");
  assert.match(formatCalendarDate(result.nextBirthday), /18 de octubre/);
  assert.match(
    formatEventDate(result.celebration.startsAt),
    /16 de octubre de 2026/,
  );
  assert.match(formatTime(result.celebration.startsAt), /5:00/);
});

test("sin evento no inventa celebración; no reutiliza eventos de otros años", () => {
  const list = [employee("Mía", 18, 10)];
  assert.equal(getNextBirthday(list, [], "2026-10-13").celebration, undefined);
  assert.equal(
    getNextBirthday(list, [event("2025-10-16T17:00:00-04:00")], "2026-10-13")
      .celebration,
    undefined,
  );
});

test("resuelve el año del evento en la zona horaria de República Dominicana", () => {
  const result = getNextBirthday(
    [employee("Mía", 1, 1)],
    [event("2026-01-01T01:00:00Z")],
    "2026-01-01",
  );
  assert.equal(result.celebration, undefined); // En Santo Domingo aún es 31 de diciembre de 2025.
});

test("el 29 de febrero ocurre en el próximo año bisiesto válido", () => {
  assert.equal(
    getNextBirthday([employee("Mía", 29, 2)], [], "2026-10-13").nextBirthday,
    "2028-02-29",
  );
});

test("lista vacía y fechas inválidas tienen resultados explícitos", () => {
  assert.equal(getNextBirthday([], [], "2026-10-13"), undefined);
  assert.throws(
    () => getNextBirthday([employee("Mía", 31, 4)], [], "2026-10-13"),
    RangeError,
  );
  assert.throws(() => getNextBirthday([], [], "2026-02-30"), RangeError);
});

test("getOfficeCurrentDate devuelve fecha válida de República Dominicana", () => {
  const current = getOfficeCurrentDate();
  assert.match(current.todayIso, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(current.currentMonth >= 1 && current.currentMonth <= 12);
  assert.ok(current.currentYear >= 2026);
});

test("el día, mes y año cambian a medianoche de Santo Domingo, no de UTC", () => {
  assert.equal(OFFICE_TIME_ZONE, "America/Santo_Domingo");
  assert.deepEqual(getOfficeCurrentDate(new Date("2027-01-01T03:59:59Z")), {
    todayIso: "2026-12-31", currentMonth: 12, currentYear: 2026,
  });
  assert.deepEqual(getOfficeCurrentDate(new Date("2027-01-01T04:00:00Z")), {
    todayIso: "2027-01-01", currentMonth: 1, currentYear: 2027,
  });
  assert.equal(formatOfficeDate("2027-01-01T03:59:59Z", {
    day: "numeric", month: "long", year: "numeric",
  }), "31 de diciembre de 2026");
});

test("crear y editar una celebración conserva la hora de oficina en invierno y verano", () => {
  for (const [local, utc] of [
    ["2026-12-11T10:00", "2026-12-11T14:00:00.000Z"],
    ["2026-07-11T10:00", "2026-07-11T14:00:00.000Z"],
    ["2026-12-31T23:30", "2027-01-01T03:30:00.000Z"],
    ["2027-01-01T00:00", "2027-01-01T04:00:00.000Z"],
    ["2028-02-29T10:00", "2028-02-29T14:00:00.000Z"],
  ]) {
    assert.equal(officeDateTimeToIso(local), utc);
    assert.equal(formatOfficeDateTimeInput(utc), local);
  }
  assert.match(formatTime("2026-12-11T14:00:00Z"), /10:00/);
});

test("el formulario rechaza fechas imposibles y valores con una zona horaria ajena", () => {
  for (const invalid of [
    "", "invalid", "2026-02-30T10:00", "2026-02-29T10:00",
    "2026-04-31T10:00", "2026-12-11T24:00", "2026-12-11T10:60",
    "2026-12-11", "2026-12-11T10:00Z", "2026-12-11T10:00-05:00",
  ]) assert.equal(officeDateTimeToIso(invalid), null, invalid);
});

test("getBirthdaysOfMonth filtra y ordena por dia", () => {
  const emps = [
    employee("Pedro", 24, 10),
    employee("Mía", 5, 10),
    employee("Lucía", 18, 3),
  ];
  const oct = getBirthdaysOfMonth(emps, 10);
  assert.equal(oct.length, 2);
  assert.equal(oct[0].id, "Mía");
  assert.equal(oct[1].id, "Pedro");
  const march = getBirthdaysOfMonth(emps, 3);
  assert.equal(march.length, 1);
  assert.equal(march[0].id, "Lucía");
});

test("profileToEmployee y celebrationRowToCelebration adaptan modelos", () => {
  assert.equal(
    profileToEmployee({
      id: "u1",
      first_name: "Test",
      last_name: "User",
      birthday_day: null,
      birthday_month: null,
    }),
    null,
  );
  const emp = profileToEmployee({
    id: "u1",
    first_name: "Test",
    last_name: "User",
    job_title: "Diseñador",
    birthday_day: 15,
    birthday_month: 6,
    avatar_path: "u1/avatar.webp",
  });
  assert.deepEqual(emp, {
    id: "u1",
    name: "Test User",
    role: "Diseñador",
    photo: "/api/avatars/u1",
    birthday: { day: 15, month: 6 },
  });
  const cel = celebrationRowToCelebration({
    id: "c1",
    employee_id: "u1",
    title: "¡Festejo!",
    invitation: "Todos invitados",
    starts_at: "2026-06-15T16:00:00-04:00",
    location: "Sala A",
    image_url: null,
  });
  assert.equal(cel.image, "/images/celebration.jpg");
  assert.equal(cel.employeeId, "u1");
});

test("formatCountdown, MONTH_NAMES y profileToParticipant", () => {
  assert.equal(MONTH_NAMES.length, 12);
  assert.equal(MONTH_NAMES[0], "Enero");
  assert.equal(MONTH_NAMES[11], "Diciembre");

  const future = new Date(Date.now() + 125_000).toISOString();
  const cd = formatCountdown(future);
  assert.equal(cd.expired, false);
  assert.match(cd.text, /^\d{2}:\d{2}$/);

  const past = new Date(Date.now() - 5_000).toISOString();
  const cdPast = formatCountdown(past);
  assert.equal(cdPast.expired, true);
  assert.equal(cdPast.text, "00:00 (Tiempo cumplido)");

  const part = profileToParticipant({
    id: "p1",
    first_name: "Juan",
    last_name: "Pérez",
    job_title: "Desarrollador",
    avatar_path: "p1/pic.webp",
  });
  assert.deepEqual(part, {
    id: "p1",
    name: "Juan Pérez",
    role: "Desarrollador",
    photo: "/api/avatars/p1",
    birthday: { day: 1, month: 1 },
  });

  const emptyPart = profileToParticipant(null);
  assert.equal(emptyPart.name, "Compañero DIRCOM");
  assert.equal(emptyPart.photo, undefined);
});
