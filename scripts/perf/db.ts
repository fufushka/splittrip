/**
 * База вимірів `perf` і шаблон `perf_tpl_<hash>` (architecture.md лаби 5, розд. 4.3; ADR-0032):
 * скидання копією шаблону перед кожним сценарієм серії, фікстура k6 (розд. 5.1), `count(*)` і
 * контрольна сума для заголовків звітів (крит. 12). Спільне для `load`, `profile`, `perf:db`,
 * `perf:seed`, `perf:clean`. Бази тестів `run_<id>` і `postgres` не змінюються — з `postgres`
 * лише читається `auth.users`.
 *
 * Шаблон будує `seed.ts`, а його CLI викликає `ensureTemplate` звідси — цикл імпортів навмисний:
 * обидва модулі на верхньому рівні лише оголошують, а не викликають один одного.
 */
import postgres from 'postgres';

import { BIG_TRIPS, BIG_TRIP_NAME, TRIPS_PER_OWNER, buildTemplate, templateName } from './seed.ts';
import { PERF_EMAILS, STRESS_EMAIL, VU_OWNERS, ensurePerfUsers, readPerfUserIds } from './users.ts';

export const PERF_DB = 'perf';
const TEMPLATE_PREFIX = 'perf_tpl_';

export function dbUrl(db: string): string {
  return `postgres://postgres:postgres@127.0.0.1:54322/${db}`;
}

/** Одне з'єднання з базою `db` локального Supabase, без NOTICE у вивід. */
export function openDb(db: string, options: { prepare?: boolean } = {}): postgres.Sql {
  return postgres(dbUrl(db), { max: 1, onnotice: () => undefined, ...options });
}

/** Ідентифікатор для DDL, де параметри неможливі (`create database` тощо). */
export function quote(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/** Секунди з точністю 0,1 від `started` (`performance.now()`). */
export function secondsSince(started: number): number {
  return Math.round((performance.now() - started) / 100) / 10;
}

export async function databaseExists(admin: postgres.Sql, name: string): Promise<boolean> {
  const rows = await admin`select 1 from pg_database where datname = ${name}`;
  return rows.length > 0;
}

export interface TripFixture {
  id: string;
  participantIds: string[];
  expenses: number;
}

export interface Fixtures {
  /** 50 VU-власників; індекс i → VU i+1, по 5 поїздок. */
  typical: { email: string; trips: TripFixture[] }[];
  /** Велика поїздка №1 власника №51. */
  stress: { email: string; trip: TripFixture };
  /** Усі 3 великі поїздки (`perf:db` бере №2). */
  bigTrips: TripFixture[];
}

export interface DataSummary {
  counts: Record<string, number>;
  sums: { expenses: string; shares: string };
}

/**
 * Шаблон для поточних міграцій, версії генератора й id користувачів Auth; немає — будує
 * (`seed.ts`, хвилини). Id спершу читаються з `auth.users`, щоб наявний шаблон не вимагав
 * запитів до Auth; логін — лише коли когось немає або шаблон треба будувати.
 */
export async function ensureTemplate(): Promise<{
  template: string;
  built: boolean;
  seconds: number;
}> {
  const started = performance.now();
  const admin = openDb('postgres');
  try {
    const known = await readPerfUserIds(admin);
    if (known !== undefined) {
      const template = templateName(known);
      if (await databaseExists(admin, template)) {
        return { template, built: false, seconds: secondsSince(started) };
      }
    }
    const users = await ensurePerfUsers();
    const template = templateName(users.map((user) => user.id));
    const built = !(await databaseExists(admin, template));
    if (built) await buildTemplate(admin, template, users);
    return { template, built, seconds: secondsSince(started) };
  } finally {
    await admin.end({ timeout: 5 });
  }
}

/**
 * `drop database if exists perf with (force)` → `create database perf template … strategy
 * file_copy` (розд. 4.3); `seconds` — лише ці два кроки, без `ensureTemplate`.
 */
export async function resetPerf(): Promise<{
  template: string;
  seconds: number;
  summary: DataSummary;
}> {
  const { template } = await ensureTemplate();
  const admin = openDb('postgres');
  let seconds: number;
  try {
    const started = performance.now();
    await admin.unsafe(`drop database if exists ${quote(PERF_DB)} with (force)`);
    await admin.unsafe(
      `create database ${quote(PERF_DB)} template ${quote(template)} strategy file_copy`,
    );
    seconds = secondsSince(started);
  } finally {
    await admin.end({ timeout: 5 });
  }
  return { template, seconds, summary: await dataSummary(PERF_DB) };
}

interface FixtureRow {
  owner_id: string;
  id: string;
  name: string;
  participant_ids: string[];
  expenses: number;
}

const fixture = (row: FixtureRow): TripFixture => ({
  id: row.id,
  participantIds: row.participant_ids,
  expenses: row.expenses,
});

/** Поїздки VU-власників і великі поїздки з бази `perf`; учасники — за `position`. */
export async function readFixtures(): Promise<Fixtures> {
  const admin = openDb('postgres');
  const ids = await readPerfUserIds(admin).finally(() => admin.end({ timeout: 5 }));
  if (ids === undefined) {
    throw new Error('Немає користувачів perf-* в Auth: спершу npm run perf:seed');
  }
  const sql = openDb(PERF_DB);
  let rows: FixtureRow[];
  try {
    rows = await sql<FixtureRow[]>`
      select t.owner_id, t.id, t.name,
             array(select p.id from participants p
                    where p.trip_id = t.id order by p.position) as participant_ids,
             (select count(*) from expenses e where e.trip_id = t.id)::int as expenses
        from trips t
       where t.owner_id in ${sql(ids)}
       order by t.owner_id, t.id`;
  } finally {
    await sql.end({ timeout: 5 });
  }
  const tripsOf = (owner: string): FixtureRow[] => rows.filter((row) => row.owner_id === owner);

  const typical = ids.slice(0, VU_OWNERS).map((owner, i) => {
    const trips = tripsOf(owner);
    const email = PERF_EMAILS[i] ?? '';
    if (trips.length !== TRIPS_PER_OWNER || trips.some((t) => t.name.startsWith(BIG_TRIP_NAME))) {
      throw new Error(
        `Фікстура: у ${email} ${String(trips.length)} поїздок, а не ${String(TRIPS_PER_OWNER)}`,
      );
    }
    return { email, trips: trips.map(fixture) };
  });
  const bigTrips = tripsOf(ids[VU_OWNERS] ?? '')
    .filter((row) => row.name.startsWith(BIG_TRIP_NAME))
    .map(fixture);
  const [first] = bigTrips;
  if (bigTrips.length !== BIG_TRIPS || first === undefined) {
    throw new Error(`Фікстура: у ${STRESS_EMAIL} ${String(bigTrips.length)} великих поїздок`);
  }
  return { typical, stress: { email: STRESS_EMAIL, trip: first }, bigTrips };
}

/** `count(*)` кожної таблиці схеми `public` і `sum(amount)` витрат і часток. */
export async function dataSummary(db = PERF_DB): Promise<DataSummary> {
  const sql = openDb(db);
  try {
    const tables = await sql<{ name: string }[]>`
      select tablename as name from pg_tables where schemaname = 'public' order by tablename`;
    const counts: Record<string, number> = {};
    for (const { name } of tables) {
      const [row] = await sql<{ n: number }[]>`select count(*)::int as n from ${sql(name)}`;
      counts[name] = row?.n ?? 0;
    }
    const [sums] = await sql<{ expenses: string; shares: string }[]>`
      select (select coalesce(sum(amount), 0) from expenses)::text as expenses,
             (select coalesce(sum(amount), 0) from expense_shares)::text as shares`;
    return { counts, sums: { expenses: sums?.expenses ?? '0', shares: sums?.shares ?? '0' } };
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** `perf` і всі `perf_tpl_*` (зокрема недобудовані `…_build`) — для `perf:clean`. */
export async function dropPerfDatabases(): Promise<string[]> {
  const admin = openDb('postgres');
  try {
    const rows = await admin<{ name: string }[]>`
      select datname as name from pg_database
       where datname = ${PERF_DB} or starts_with(datname, ${TEMPLATE_PREFIX})
       order by datname`;
    for (const { name } of rows) {
      await admin.unsafe(`drop database if exists ${quote(name)} with (force)`);
    }
    return rows.map((row) => row.name);
  } finally {
    await admin.end({ timeout: 5 });
  }
}
