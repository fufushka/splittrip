/**
 * Старт контейнера й міграції (spec лаби 4, крит. 16–22; architecture.md лаби 4, розд. 7, 9).
 * Кожен тест — своя база `mig_<uuid>` на сервері бази прогону (advisory locks діють у межах
 * бази); бази видаляються в `after` з `force`. Застосунок — `composeApp` з фікстурою
 * `test/fixtures/db/<сценарій>` чи справжнім `db/`; перевіряються логи, `schema_migrations`,
 * `pg_index` і `/ready` через `inject`. На `STORAGE=memory` набір пропускається.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { after, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import postgres from 'postgres';

import { type App, ConfigError, composeApp } from '../../src/compose.ts';
import { MigrationError } from '../../src/modules/storage/index.ts';
import { MODE, PASSWORD } from './harness.ts';

const skip = MODE !== 'postgres' && 'лише для npm run test:api:db';
const FIXTURES = 'test/fixtures/db';
const STARTUP_LINE = /^(structure|seed|background):/;
/** Міграції структури справжнього `db/`: тест не прив'язаний до 0001–0003, нова не ламає його. */
const STRUCTURE_FILES = readdirSync('db/migrations').filter((name) =>
  /^\d{4}-.+\.sql$/.test(name),
).length;

type Log = Record<string, unknown>;

const created: string[] = [];
const clients: postgres.Sql[] = [];
let admin: postgres.Sql | undefined;

/** URL бази на тому самому сервері, що й база прогону з `DATABASE_URL`. */
function urlOf(database: string): string {
  const url = new URL(process.env.DATABASE_URL ?? '');
  url.pathname = `/${database}`;
  return url.href;
}

/** Своя база на тест; адмін-з'єднання — база `postgres` сервера прогону. */
async function database(): Promise<{ url: string; sql: postgres.Sql }> {
  admin ??= postgres(urlOf('postgres'), { max: 1, onnotice: () => undefined });
  const name = `mig_${randomUUID().replaceAll('-', '')}`;
  await admin.unsafe(`create database ${name}`);
  created.push(name);
  const url = urlOf(name);
  const sql = postgres(url, { max: 4, onnotice: () => undefined });
  clients.push(sql);
  return { url, sql };
}

after(async () => {
  for (const sql of clients) await sql.end({ timeout: 5 });
  for (const name of created) await admin?.unsafe(`drop database if exists ${name} with (force)`);
  await admin?.end({ timeout: 5 });
});

/** Env застосунку на базі тесту: без чужих `MIGRATION_DATABASE_URL` і `SEED_OWNER_ID`. */
function envFor(url: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    STORAGE: 'postgres',
    DATABASE_URL: url,
    MIGRATION_DATABASE_URL: undefined,
    SEED_OWNER_ID: undefined,
    LOG_LEVEL: 'info',
    ...extra,
  };
}

async function start(
  url: string,
  dbDir: string,
  extra: NodeJS.ProcessEnv = {},
  logs: Log[] = [],
): Promise<{ app: App; logs: Log[] }> {
  const app = await composeApp({
    env: envFor(url, extra),
    dbDir,
    logStream: {
      write(line) {
        logs.push(JSON.parse(line) as Log);
      },
    },
  });
  return { app, logs };
}

/** Відмова старту — помилка `composeApp`; застосунок, що все ж стартував, закривається. */
async function startFailure(
  url: string,
  dbDir: string,
  extra: NodeJS.ProcessEnv = {},
): Promise<unknown> {
  let failure: unknown;
  const app = await start(url, dbDir, extra).then(
    (started) => started.app,
    (error: unknown) => {
      failure = error;
      return undefined;
    },
  );
  if (app !== undefined) {
    await app.close();
    assert.fail('composeApp мав відхилитися до HTTP');
  }
  return failure;
}

const messages = (logs: readonly Log[]): string[] =>
  logs.map((l) => l.msg).filter((m): m is string => typeof m === 'string');

const batches = (logs: readonly Log[]): unknown[] =>
  logs.filter((l) => l.msg === 'background: batch').map((l) => l.rows);

async function ready(app: App): Promise<number> {
  return (await app.server.inject({ method: 'GET', url: '/ready' })).statusCode;
}

async function applied(sql: postgres.Sql): Promise<string[]> {
  const rows = await sql<{ name: string }[]>`select name from schema_migrations order by name`;
  return rows.map((row) => row.name);
}

async function index(
  sql: postgres.Sql,
  name: string,
): Promise<{ valid: boolean; oid: string } | undefined> {
  const [row] = await sql<{ valid: boolean; oid: string }[]>`
    select indisvalid as valid, indexrelid::text as oid
      from pg_index where indexrelid = to_regclass(${name})`;
  return row === undefined ? undefined : { valid: row.valid, oid: row.oid };
}

/** Запит застосунку `CREATE INDEX CONCURRENTLY` зараз виконується (чекає знімок тесту). */
async function cicRunning(sql: postgres.Sql): Promise<boolean> {
  const rows = await sql`
    select 1 from pg_stat_activity
     where datname = current_database() and application_name = 'splittrip'
       and state = 'active' and query ilike '%index concurrently%'`;
  return rows.length > 0;
}

/**
 * Час сервера БД у мс. Тривалість `lock_timeout` міряється тим самим годинником, що й сам
 * тайм-аут: годинник хоста (Windows + VM Docker) показував 3 с сервера як 2,9 с.
 */
async function serverMs(sql: postgres.Sql): Promise<number> {
  const [row] = await sql<{ ms: number }[]>`
    select (extract(epoch from clock_timestamp()) * 1000)::float8 as ms`;
  return row?.ms ?? Number.NaN;
}

async function until(what: string, check: () => Promise<boolean> | boolean): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!(await check())) {
    if (Date.now() > deadline) assert.fail(`не дочекалися: ${what}`);
    await delay(50);
  }
}

/**
 * Відкрита транзакція тесту: `first` виконується в ній, далі вона чекає `release()`. Знімок
 * repeatable read тримає CIC (той чекає старші знімки), `lock table` — міграцію структури.
 */
async function hold(
  sql: postgres.Sql,
  mode: string,
  first: (tx: postgres.TransactionSql) => Promise<unknown>,
): Promise<() => Promise<void>> {
  const opened = Promise.withResolvers<undefined>();
  const released = Promise.withResolvers<undefined>();
  const done = sql.begin(mode, async (tx) => {
    await first(tx);
    opened.resolve(undefined);
    await released.promise;
  });
  await Promise.race([opened.promise, done]);
  return async () => {
    released.resolve(undefined);
    await done;
  };
}

const snapshot = (sql: postgres.Sql) =>
  hold(sql, 'isolation level repeatable read', (tx) => tx`select 1`);

describe('крит. 16: міграції структури до HTTP', { skip }, () => {
  it('синтаксична помилка → MigrationError з файлом і SQLSTATE; в обліку лише 0001', async () => {
    const db = await database();
    const failure = await startFailure(db.url, `${FIXTURES}/structure-error`);
    assert.ok(failure instanceof MigrationError, String(failure));
    assert.equal(failure.file, '0002-broken.sql');
    assert.equal(failure.code, '42601');
    assert.deepEqual(await applied(db.sql), ['0001-t.sql']);
  });

  it('таблицю тримає інша транзакція → 55P03 за ≥ 3 і < 10 с (lock_timeout); облік порожній', async () => {
    const db = await database();
    await db.sql`create table t (id integer)`;
    const release = await hold(db.sql, 'read write', (tx) => tx`lock table t in access share mode`);
    // Окреме з'єднання тесту (не те, що тримає lock): мітки часу до старту й після відмови.
    const started = await serverMs(db.sql);
    const failure = await startFailure(db.url, `${FIXTURES}/lock-timeout`);
    const elapsed = (await serverMs(db.sql)) - started;
    await release();
    assert.ok(failure instanceof MigrationError, String(failure));
    assert.equal(failure.file, '0001-add-column.sql');
    assert.equal(failure.code, '55P03');
    assert.ok(elapsed >= 3000 && elapsed < 10_000, `${String(Math.round(elapsed))} мс`);
    assert.deepEqual(await applied(db.sql), []);
  });

  it('URL міграцій на transaction pooler (:6543/) → ConfigError до HTTP (009, п. 24)', async () => {
    const url = 'postgres://postgres:postgres@127.0.0.1:6543/postgres';
    await assert.rejects(composeApp({ env: envFor(url) }), ConfigError);
  });
});

describe('крит. 17: seed з SEED_OWNER_ID', { skip }, () => {
  const counts = async (sql: postgres.Sql) => {
    const [row] = await sql`
      select (select count(*) from trips)::int as trips,
             (select count(*) from participants)::int as participants,
             (select count(*) from expenses)::int as expenses,
             (select count(*) from expense_shares)::int as shares,
             (select count(*) from transfers)::int as transfers`;
    return { ...row };
  };

  it('до HTTP — демо-поїздка з Σ балансів 0; повтор не дублює; без змінної — нічого; not-a-uuid — відмова', async () => {
    const db = await database();
    const empty = { trips: 0, participants: 0, expenses: 0, shares: 0, transfers: 0 };

    // Без змінної seed пропускається; користувача Supabase Auth створює сам застосунок.
    const plain = await start(db.url, 'db');
    assert.ok(messages(plain.logs).includes('seed: skipped'));
    assert.deepEqual(await counts(db.sql), empty);
    const signup = await plain.app.server.inject({
      method: 'POST',
      url: '/auth/signup',
      payload: { email: `seed-${randomUUID()}@example.com`, password: PASSWORD },
    });
    assert.equal(signup.statusCode, 201, signup.body);
    const session = JSON.parse(signup.body) as { user: { id: string }; accessToken: string };
    await plain.app.close();

    const seeded = await start(db.url, 'db', { SEED_OWNER_ID: session.user.id });
    // Жодного запиту HTTP ще не було — поїздка вже в БД.
    const once = await counts(db.sql);
    assert.deepEqual(once, { trips: 1, participants: 3, expenses: 2, shares: 5, transfers: 1 });
    assert.ok(messages(seeded.logs).includes('seed: applied'));
    const [trip] = await db.sql<{ id: string }[]>`
      select id from trips where owner_id = ${session.user.id}`;
    const res = await seeded.app.server.inject({
      method: 'GET',
      url: `/trips/${trip?.id ?? ''}/balances`,
      headers: { authorization: `Bearer ${session.accessToken}` },
    });
    assert.equal(res.statusCode, 200, res.body);
    const amounts = (JSON.parse(res.body) as { balances: { amount: number }[] }).balances.map(
      (b) => b.amount,
    );
    assert.deepEqual(amounts, [16666, 11667, -28333]);
    assert.equal(
      amounts.reduce((sum, amount) => sum + amount, 0),
      0,
    );
    await seeded.app.close();

    const again = await start(db.url, 'db', { SEED_OWNER_ID: session.user.id });
    await again.app.close();
    assert.deepEqual(await counts(db.sql), once);

    const failure = await startFailure(db.url, 'db', { SEED_OWNER_ID: 'not-a-uuid' });
    assert.equal((failure as { code?: unknown }).code, '22P02', String(failure));
    assert.deepEqual(await counts(db.sql), once);
  });
});

describe('крит. 18–19: фон після HTTP і один виконавець', { skip }, () => {
  const dir = `${FIXTURES}/background`;

  it('дані батчами, потім CIC поза транзакцією; індекс валідний; /ready 200 весь час', async () => {
    const db = await database();
    const { app, logs } = await start(db.url, dir);
    const release = await snapshot(db.sql);
    const background = app.startBackground();
    await until('CIC чекає знімок тесту', () => cicRunning(db.sql));
    assert.equal(await ready(app), 200);
    await release();
    await background;
    assert.equal(await ready(app), 200);
    assert.deepEqual(batches(logs), [1000, 1000, 500, 0]);
    assert.equal((await index(db.sql, 't_v_idx'))?.valid, true);
    assert.deepEqual(await applied(db.sql), [
      '0001-t.sql',
      'data/0001-fill.sql',
      'indexes/0001-t-v.sql',
    ]);
    const [left] = await db.sql<{ n: number }[]>`select count(*)::int as n from t where v is null`;
    assert.equal(left?.n, 0);
    await app.close();
  });

  it('два застосунки на одній базі: кроки виконує один, інший — lock busy', async () => {
    const db = await database();
    const logs: Log[] = [];
    const first = await start(db.url, dir, {}, logs);
    const second = await start(db.url, dir, {}, logs);
    const release = await snapshot(db.sql);
    const working = first.app.startBackground();
    await until('CIC першого', () => cicRunning(db.sql));
    const waiting = second.app.startBackground();
    await until('lock busy у другого', () => messages(logs).includes('background: lock busy'));
    // Другий чекав би lock ще 30 с; close() скасовує очікування.
    await second.app.close();
    await waiting;
    await release();
    await working;
    const executing = logs.filter((l) => l.msg === 'background: step executing');
    assert.deepEqual(
      executing.map((l) => l.step),
      ['data/0001-fill.sql', 'indexes/0001-t-v.sql'],
    );
    assert.deepEqual(batches(logs), [1000, 1000, 500, 0]);
    assert.equal(messages(logs).filter((m) => m === 'background: lock busy').length, 1);
    assert.ok(!messages(logs).includes('background: step failed'));
    assert.equal((await index(db.sql, 't_v_idx'))?.valid, true);
    await first.app.close();
  });
});

describe('крит. 20: збій фону', { skip }, () => {
  it('помилка кроку → лог із SQLSTATE, /ready 200, запису немає; наступний старт виконує', async () => {
    const db = await database();
    const dir = `${FIXTURES}/bg-failure`;
    const first = await start(db.url, dir);
    await first.app.startBackground();
    const failed = first.logs.find((l) => l.msg === 'background: step failed');
    assert.equal(failed?.step, 'data/0001-gated.sql');
    assert.equal(failed.code, '42P01');
    assert.equal(await ready(first.app), 200);
    assert.deepEqual(await applied(db.sql), ['0001-t.sql']);
    await first.app.close();

    await db.sql`create table gate (id integer)`;
    await db.sql`insert into gate values (1)`;
    const second = await start(db.url, dir);
    await second.app.startBackground();
    assert.deepEqual(batches(second.logs), [10, 0]);
    assert.deepEqual(await applied(db.sql), ['0001-t.sql', 'data/0001-gated.sql']);
    await second.app.close();
  });
});

describe('крит. 21: перерваний індекс', { skip }, () => {
  const dir = `${FIXTURES}/invalid-index`;

  it('невалідний індекс: старт видаляє його, будує заново й обліковує', async () => {
    const db = await database();
    const first = await start(db.url, dir);
    await first.app.close();
    // CIC на дублікатах падає з 23505 і лишає INVALID-індекс; потім дублікат прибирається.
    await db.sql`insert into t (id, v) values (1001, 1)`;
    await assert.rejects(
      db.sql.unsafe('create unique index concurrently t_v_key on t (v)'),
      (error: { code?: string }) => error.code === '23505',
    );
    const invalid = await index(db.sql, 't_v_key');
    assert.equal(invalid?.valid, false);
    await db.sql`delete from t where id = 1001`;

    const second = await start(db.url, dir);
    await second.app.startBackground();
    const rebuilt = await index(db.sql, 't_v_key');
    assert.equal(rebuilt?.valid, true);
    assert.notEqual(rebuilt.oid, invalid.oid);
    assert.deepEqual(await applied(db.sql), ['0001-t.sql', 'indexes/0001-t-v-key.sql']);
    await second.app.close();
  });

  it('close() посеред CIC ≤ 10 с; наступний старт — валідний індекс', async () => {
    const db = await database();
    const first = await start(db.url, dir);
    const release = await snapshot(db.sql);
    const background = first.app.startBackground();
    await until('CIC чекає знімок тесту', () => cicRunning(db.sql));
    const started = performance.now();
    await first.app.close();
    const elapsed = performance.now() - started;
    await background;
    await release();
    assert.ok(elapsed <= 10_000, `${String(Math.round(elapsed))} мс`);
    assert.notEqual((await index(db.sql, 't_v_key'))?.valid, true);
    assert.deepEqual(await applied(db.sql), ['0001-t.sql']);

    const second = await start(db.url, dir);
    await second.app.startBackground();
    assert.equal((await index(db.sql, 't_v_key'))?.valid, true);
    assert.deepEqual(await applied(db.sql), ['0001-t.sql', 'indexes/0001-t-v-key.sql']);
    await second.app.close();
  });
});

describe('крит. 22: лог старту', { skip }, () => {
  it('справжній db/, повторний старт: нічого нового — три рядки', async () => {
    const db = await database();
    const first = await start(db.url, 'db');
    assert.ok(messages(first.logs).includes(`structure: applied ${String(STRUCTURE_FILES)}`));
    await first.app.close();

    const second = await start(db.url, 'db');
    await second.app.startBackground();
    assert.deepEqual(
      messages(second.logs).filter((m) => STARTUP_LINE.test(m)),
      ['structure: none pending', 'seed: skipped', 'background: data 0, indexes 0'],
    );
    await second.app.close();
  });
});
