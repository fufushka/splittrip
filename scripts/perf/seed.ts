/**
 * `npm run perf:seed` — шаблон даних вимірів `perf_tpl_<hash>` без вимірів (architecture.md
 * лаби 5, розд. 4.2–4.3, 17; ADR-0032). Уже є — нічого не будує.
 *
 * Дані (spec «Дані»; 003, п. 14; 009, п. 28): 1 000 власників (№1–50 — VU, №51 — стрес, решта
 * — UUID генератора без Auth), по 5 поїздок `open`/`UAH` з 2025 року (5 000) + 3 великі в №51;
 * 4–8 учасників; 100–300 витрат рівномірно (у великих — 2 000), 80% `equal` / 20% `exact`,
 * частки на всіх учасників; 0–10 переказів. Значення — функції номера рядка через `md5` у SQL,
 * без `random()`; id — UUIDv7 з часу рядка, як у застосунку. Генерація —
 * `insert … select … generate_series` на сервері, транзакція на 250 поїздок.
 *
 * Порядок: `prepareDatabase` (структура кодом застосунку) → генерація → `startBackground`
 * (`db/data`, `db/indexes` на заповнених таблицях, з обліком) → `VACUUM ANALYZE` → інваріанти
 * I1, I3, I4, I6 у SQL і `GET …/balances` на вибірці (Σ = 0) → перейменування `…_build` у
 * шаблон: шаблон із таким іменем існує, лише якщо побудований повністю. Порушення → код 2.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import type postgres from 'postgres';

import { composeApp } from '../../src/compose.ts';
import { type Logger, setLogger } from '../../src/modules/context/index.ts';
import { prepareDatabase, startBackground } from '../../src/modules/storage/index.ts';
import { localSupabase } from '../supabase-env.ts';
import { dataSummary, dbUrl, ensureTemplate, openDb, quote, secondsSince } from './db.ts';
import { type PerfUser, VU_OWNERS } from './users.ts';

/** Змінюється з кожною зміною даних генератора: інший `hash` → новий шаблон (розд. 4.3). */
export const GENERATOR_VERSION = 1;

const OWNERS = 1000;
export const TRIPS_PER_OWNER = 5;
const TRIPS = OWNERS * TRIPS_PER_OWNER;
/** Власник стресу — №51, одразу після VU-власників. */
const STRESS_OWNER = VU_OWNERS + 1;
export const BIG_TRIPS = 3;
const BIG_EXPENSES = 2000;
/** Великі поїздки — №5001–5003 з назвою «Велика поїздка 1…3»; за нею їх знаходить фікстура. */
export const BIG_TRIP_NAME = 'Велика поїздка';
const PARTICIPANTS = { min: 4, max: 8 };
const EXPENSES = { min: 100, max: 300 };
const TRANSFERS = { min: 0, max: 10 };
/** Як суми `POST` у суміші k6 (розд. 5.1): 1–10 000 грн. */
const AMOUNT = { min: 100, max: 1_000_000 };
const EXACT_PERCENT = 20;
const BATCH_TRIPS = 250;
const START = '2025-01-01 00:00:00+00';
const DB_DIR = 'db';

/**
 * Ім'я шаблону: перші 12 hex SHA-256 від версії генератора, вмісту
 * `db/{migrations,data,indexes}/*.sql` і id користувачів Auth (розд. 4.3).
 */
export function templateName(userIds: readonly string[]): string {
  const hash = createHash('sha256');
  hash.update(`generator ${String(GENERATOR_VERSION)}\n`);
  for (const kind of ['migrations', 'data', 'indexes']) {
    const dir = join(DB_DIR, kind);
    if (!existsSync(dir)) continue;
    const files = readdirSync(dir)
      .filter((name) => name.endsWith('.sql'))
      .sort();
    for (const file of files) {
      hash.update(`${kind}/${file}\n`);
      hash.update(readFileSync(join(dir, file)));
    }
  }
  hash.update(`users ${userIds.join(',')}\n`);
  return `perf_tpl_${hash.digest('hex').slice(0, 12)}`;
}

/** Ціле без знака 0…2³²−1 з `i`-ї четвірки байтів md5-рядка `m`. */
const u32 = (m: string, i: number): string =>
  `('x' || substr(${m}, ${String(1 + 8 * i)}, 8))::bit(32)::bigint`;

/** Ціле з `[min, max]` рівномірно за `u32`. */
const between = (m: string, i: number, range: { min: number; max: number }): string =>
  `(${String(range.min)} + ${u32(m, i)} % ${String(range.max - range.min + 1)})`;

/** UUID версії `version` з 12 hex префікса й md5 `m`; варіант RFC 9562 (`10xx`). */
const uuid = (prefix: string, version: string, m: string): string =>
  `(${prefix} || '${version}' || substr(${m}, 13, 3) ` +
  `|| substr('89ab', 1 + ('x' || substr(${m}, 16, 1))::bit(4)::int % 4, 1) ` +
  `|| substr(${m}, 17, 15))::uuid`;

/** UUIDv7: 48 біт мілісекунд із `ts`, як `newId` застосунку для рядка, створеного в `ts`. */
const uuid7 = (ts: string, m: string): string =>
  uuid(`lpad(to_hex((extract(epoch from ${ts}) * 1000)::bigint), 12, '0')`, '7', m);

/** Власники без Auth: UUIDv4-форма, як `sub` Supabase Auth. */
const uuid4 = (m: string): string => uuid(`substr(${m}, 1, 12)`, '4', m);

/**
 * Один батч: `$1…$2` — номери поїздок, `$3` — id власників №1–51 з Auth. Тимчасові таблиці
 * живуть до коміту й тримають id для зв'язків; у шаблон потрапляють лише таблиці схеми.
 */
const BATCH: readonly string[] = [
  `create temp table gen_trips (n int, id uuid, owner_id uuid, ts timestamptz,
                                np int, ne int, nt int, name text) on commit drop`,
  `insert into gen_trips
   select g.n, ${uuid7('x.ts', 'x.mi')},
          coalesce(($3::uuid[])[x.owner], ${uuid4("md5('owner:' || x.owner)")}),
          x.ts, ${between('x.m', 0, PARTICIPANTS)},
          case when g.n > ${String(TRIPS)} then ${String(BIG_EXPENSES)}
               else ${between('x.m', 1, EXPENSES)} end,
          ${between('x.m', 2, TRANSFERS)},
          case when g.n > ${String(TRIPS)} then '${BIG_TRIP_NAME} ' || (g.n - ${String(TRIPS)})
               else 'Поїздка ' || g.n end
     from generate_series($1::int, $2::int) as g(n)
    cross join lateral (
          select md5('trip:' || g.n) as m, md5('trip-id:' || g.n) as mi,
                 timestamptz '${START}' + make_interval(hours => g.n - 1) as ts,
                 case when g.n > ${String(TRIPS)} then ${String(STRESS_OWNER)}
                      else (g.n - 1) % ${String(OWNERS)} + 1 end as owner) as x`,
  `analyze gen_trips`,
  `insert into trips (id, owner_id, name, currency, status, closed_at, created_at)
   select id, owner_id, name, 'UAH', 'open', null, ts from gen_trips order by n`,

  `create temp table gen_participants (n int, p int, id uuid, trip_id uuid) on commit drop`,
  `insert into gen_participants
   select tr.n, p.p, ${uuid7('tr.ts + make_interval(secs => p.p)', 'y.m')}, tr.id
     from gen_trips tr
    cross join lateral generate_series(1, tr.np) as p(p)
    cross join lateral (select md5('participant:' || tr.n || ':' || p.p) as m) as y`,
  `analyze gen_participants`,
  `insert into participants (id, trip_id, name, position)
   select id, trip_id, 'Учасник ' || p, p from gen_participants order by n, p`,

  `create temp table gen_expenses (n int, j int, np int, trip_id uuid, id uuid, payer int,
                                   amount bigint, split_mode text, m text) on commit drop`,
  `insert into gen_expenses
   select tr.n, j.j, tr.np, tr.id, ${uuid7('tr.ts + make_interval(mins => j.j)', 'y.mi')},
          1 + ${u32('y.m', 0)} % tr.np, ${between('y.m', 1, AMOUNT)},
          case when ${u32('y.m', 2)} % 100 < ${String(EXACT_PERCENT)} then 'exact' else 'equal' end,
          y.m
     from gen_trips tr
    cross join lateral generate_series(1, tr.ne) as j(j)
    cross join lateral (select md5('expense:' || tr.n || ':' || j.j) as m,
                               md5('expense-id:' || tr.n || ':' || j.j) as mi) as y`,
  `analyze gen_expenses`,
  `insert into expenses (id, trip_id, payer_id, amount, split_mode, description)
   select e.id, e.trip_id, p.id, e.amount, e.split_mode, 'Витрата ' || e.j
     from gen_expenses e
     join gen_participants p on p.n = e.n and p.p = e.payer
    order by e.n, e.j`,
  // equal — allocateEqually (ADR-0010): ⌊a/n⌋, перші a mod n за position на 1 більші.
  // exact — 1 + ⌊(a − n)·w/Σw⌋ з вагами 1–100, залишок — останньому: кожна ≥ 1, Σ = a (I1, I6).
  `insert into expense_shares (trip_id, expense_id, participant_id, amount)
   select trip_id, expense_id, participant_id,
          case when split_mode = 'equal'
               then amount / np + case when p <= amount % np then 1 else 0 end
               else base + case when p = np
                                then amount - (sum(base) over (partition by expense_id))::bigint
                                else 0 end
          end
     from (select e.n, e.j, e.trip_id, e.id as expense_id, pa.id as participant_id, pa.p,
                  e.np, e.amount, e.split_mode,
                  1 + (e.amount - e.np) * w.w / (sum(w.w) over (partition by e.id))::bigint as base
             from gen_expenses e
             join gen_participants pa on pa.n = e.n
            cross join lateral (
                  select case when e.split_mode = 'exact'
                              then ${between(`md5(e.m || ':' || pa.p)`, 0, { min: 1, max: 100 })}
                              else 1 end as w) as w) as s
    order by n, j, p`,
  `insert into transfers (id, trip_id, from_id, to_id, amount)
   select ${uuid7('tr.ts + make_interval(mins => tr.ne + k.k)', 'y.mi')},
          tr.id, pf.id, pt.id, z.amount
     from gen_trips tr
    cross join lateral generate_series(1, tr.nt) as k(k)
    cross join lateral (select md5('transfer:' || tr.n || ':' || k.k) as m,
                               md5('transfer-id:' || tr.n || ':' || k.k) as mi) as y
    cross join lateral (select ${u32('y.m', 0)} % tr.np as f) as a
    cross join lateral (select (a.f + 1 + ${u32('y.m', 1)} % (tr.np - 1)) % tr.np as t,
                               ${between('y.m', 2, AMOUNT)} as amount) as z
     join gen_participants pf on pf.n = tr.n and pf.p = a.f + 1
     join gen_participants pt on pt.n = tr.n and pt.p = z.t + 1
    order by tr.n, k.k`,
];

/** Інваріанти architecture.md лаби 1, розд. 4, що перевіряються на даних; кожен — 0 рядків. */
const INVARIANTS: readonly (readonly [string, string])[] = [
  [
    'I1: Σ часток = сумі витрати',
    `select count(*)::int as n
       from expenses e
       left join (select expense_id, sum(amount) as total
                    from expense_shares group by expense_id) s on s.expense_id = e.id
      where s.total is distinct from e.amount`,
  ],
  [
    'I3: платник — учасник поїздки витрати',
    `select count(*)::int as n from expenses e
      where not exists (select 1 from participants p
                         where p.trip_id = e.trip_id and p.id = e.payer_id)`,
  ],
  [
    'I3: учасник частки — з поїздки витрати',
    `select count(*)::int as n from expense_shares s
      where not exists (select 1 from participants p
                         where p.trip_id = s.trip_id and p.id = s.participant_id)`,
  ],
  [
    'I3: частка — витрати тієї ж поїздки',
    `select count(*)::int as n from expense_shares s
      where not exists (select 1 from expenses e
                         where e.trip_id = s.trip_id and e.id = s.expense_id)`,
  ],
  [
    'I3: відправник переказу — учасник поїздки',
    `select count(*)::int as n from transfers t
      where not exists (select 1 from participants p
                         where p.trip_id = t.trip_id and p.id = t.from_id)`,
  ],
  [
    'I3: отримувач переказу — учасник поїздки',
    `select count(*)::int as n from transfers t
      where not exists (select 1 from participants p
                         where p.trip_id = t.trip_id and p.id = t.to_id)`,
  ],
  [
    'I4: усі поїздки open',
    `select count(*)::int as n from trips where status <> 'open' or closed_at is not null`,
  ],
  [
    'I6: суми — цілі > 0',
    `select ((select count(*) from expenses where amount <= 0)
           + (select count(*) from expense_shares where amount <= 0)
           + (select count(*) from transfers where amount <= 0))::int as n`,
  ],
];

const say = (message: string): void => {
  console.log(`perf:seed: ${message}`);
};

/** Логер `storage` під час побудови: попередження й помилки фону інакше губляться. */
function stderrLogger(): Logger {
  const print =
    (level: string) =>
    (fields: object, message?: string): void => {
      console.error(`perf:seed: ${level} ${message ?? ''} ${JSON.stringify(fields)}`);
    };
  const ignore = (): void => undefined;
  return { debug: ignore, info: ignore, warn: print('warn'), error: print('error') };
}

function batches(): [number, number][] {
  const ranges: [number, number][] = [];
  for (let lo = 1; lo <= TRIPS; lo += BATCH_TRIPS) {
    ranges.push([lo, Math.min(lo + BATCH_TRIPS - 1, TRIPS)]);
  }
  ranges.push([TRIPS + 1, TRIPS + BIG_TRIPS]);
  return ranges;
}

async function generate(db: string, ownerIds: readonly string[]): Promise<void> {
  // Без іменованих prepared statements: тимчасові таблиці перестворюються в кожному батчі.
  const sql = openDb(db, { prepare: false });
  try {
    for (const [lo, hi] of batches()) {
      const started = performance.now();
      await sql.begin(async (tx) => {
        for (const [i, statement] of BATCH.entries()) {
          await (i === 1 ? tx.unsafe(statement, [lo, hi, [...ownerIds]]) : tx.unsafe(statement));
        }
      });
      say(
        `поїздки ${String(lo)}–${String(hi)} з ${String(TRIPS + BIG_TRIPS)} (${String(secondsSince(started))} с)`,
      );
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function checkInvariants(db: string): Promise<void> {
  const sql = openDb(db);
  try {
    const broken: string[] = [];
    for (const [name, query] of INVARIANTS) {
      const [row] = await sql.unsafe<{ n: number }[]>(query);
      if (row?.n !== 0) broken.push(`${name}: ${String(row?.n)}`);
    }
    if (broken.length > 0) throw new Error(`порушено інваріанти — ${broken.join('; ')}`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** `GET /trips/:id/balances` застосунку на зібраній базі для всіх поїздок власників №1–51. */
async function checkBalances(db: string, users: readonly PerfUser[]): Promise<number> {
  const sql = openDb(db);
  const trips = await sql<{ id: string; owner_id: string }[]>`
      select id, owner_id from trips where owner_id in ${sql(users.map((u) => u.id))} order by id`.finally(
    () => sql.end({ timeout: 5 }),
  );
  const { apiUrl, anonKey } = localSupabase();
  const app = await composeApp({
    env: {
      STORAGE: 'postgres',
      DATABASE_URL: dbUrl(db),
      SUPABASE_URL: apiUrl,
      SUPABASE_ANON_KEY: anonKey,
    },
    logStream: { write: () => undefined },
  });
  try {
    const tokens = new Map(users.map((user) => [user.id, user.accessToken]));
    const broken: string[] = [];
    for (const trip of trips) {
      const res = await app.server.inject({
        method: 'GET',
        url: `/trips/${trip.id}/balances`,
        headers: { authorization: `Bearer ${tokens.get(trip.owner_id) ?? ''}` },
      });
      const total =
        res.statusCode === 200
          ? res
              .json<{ balances: { amount: number }[] }>()
              .balances.reduce((s, b) => s + b.amount, 0)
          : undefined;
      if (total !== 0) broken.push(`${trip.id}: ${String(res.statusCode)} Σ ${String(total)}`);
    }
    if (broken.length > 0) throw new Error(`баланси ≠ 0 — ${broken.slice(0, 5).join('; ')}`);
    return trips.length;
  } finally {
    await app.close();
  }
}

/** Перейменування недоступне, поки до бази хтось підключений; власні з'єднання — завершуємо. */
async function rename(admin: postgres.Sql, from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    await admin`select pg_terminate_backend(pid) from pg_stat_activity
                 where datname = ${from} and pid <> pg_backend_pid()`;
    try {
      await admin.unsafe(`alter database ${quote(from)} rename to ${quote(to)}`);
      return;
    } catch (error) {
      if ((error as { code?: string }).code !== '55006' || attempt >= 5) throw error;
      await sleep(1000);
    }
  }
}

/**
 * Будує `template` з нуля в базі `<template>_build` і перейменовує її в `template` наприкінці;
 * збій — `…_build` видаляється, шаблону немає.
 */
export async function buildTemplate(
  admin: postgres.Sql,
  template: string,
  users: readonly PerfUser[],
): Promise<void> {
  const build = `${template}_build`;
  const step = async <T>(name: string, run: () => Promise<T>): Promise<T> => {
    const started = performance.now();
    const result = await run();
    say(`${name} — ${String(secondsSince(started))} с`);
    return result;
  };
  say(`будую ${template}`);
  await admin.unsafe(`drop database if exists ${quote(build)} with (force)`);
  await admin.unsafe(`create database ${quote(build)}`);
  try {
    setLogger(stderrLogger());
    const url = dbUrl(build);
    const plan = await step('структура (prepareDatabase)', () =>
      prepareDatabase(url, DB_DIR, undefined),
    );
    await step('генерація', () =>
      generate(
        build,
        users.map((user) => user.id),
      ),
    );
    await step(
      `фон: data ${String(plan.data.length)}, indexes ${String(plan.indexes.length)}`,
      async () => {
        await startBackground(url, plan, new AbortController().signal);
        // startBackground не відхиляється: успіх — це порожній план на наступному старті.
        const left = await prepareDatabase(url, DB_DIR, undefined);
        const pending = [...left.data, ...left.indexes].map((s) => s.name);
        if (pending.length > 0) throw new Error(`фон не завершив кроки: ${pending.join(', ')}`);
      },
    );
    await step('VACUUM ANALYZE', async () => {
      const sql = openDb(build);
      await sql.unsafe('vacuum analyze').finally(() => sql.end({ timeout: 5 }));
    });
    await step('інваріанти I1, I3, I4, I6', () => checkInvariants(build));
    const sampled = await step('GET …/balances (Σ = 0)', () => checkBalances(build, users));
    say(`баланси перевірено на ${String(sampled)} поїздках`);
    await rename(admin, build, template);
  } catch (error) {
    await admin
      .unsafe(`drop database if exists ${quote(build)} with (force)`)
      .catch(() => undefined);
    throw error;
  }
}

if (import.meta.main) {
  try {
    const { template, built, seconds } = await ensureTemplate();
    say(`${template} — ${built ? `побудовано за ${String(seconds)} с` : 'уже є'}`);
    const admin = openDb('postgres');
    const [size] = await admin<{ size: string }[]>`
        select pg_size_pretty(pg_database_size(${template})) as size`.finally(() =>
      admin.end({ timeout: 5 }),
    );
    const summary = await dataSummary(template);
    say(`розмір ${size?.size ?? '?'}`);
    say(`count(*): ${JSON.stringify(summary.counts)}`);
    say(`sum(amount): витрати ${summary.sums.expenses}, частки ${summary.sums.shares}`);
  } catch (error) {
    console.error(`perf:seed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
