/**
 * `npm run perf:db -- <before|after|before2|after2>` — EXPLAIN кожного SQL операцій суміші на
 * типовій і великій №2 поїздці (spec лаби 5, крит. 5; architecture.md лаби 5, розд. 7; рішення
 * автора — ai/lab5/009, п. 29; ai/lab5/013, п. 41–42; серії `before2` / `after2` — spec-fix-02,
 * п. 6).
 *
 * Скидає `perf` із шаблону, складає застосунок у процесі з `onQuery(query, parameters)` і
 * виконує кожну операцію через `server.inject`; пойманий SQL повторює в одній транзакції з
 * ROLLBACK під `EXPLAIN (ANALYZE, BUFFERS)`. Записи `inject` уже закомічено, тож у транзакції
 * повтору їх спершу видаляють («підготовка, без плану»), а після ROLLBACK ті самі видалення
 * комітяться (013, п. 41). `/version` у процесі має дорівнювати SHA зі звітів
 * `load-<серія>-typical|stress` (013, п. 42).
 *
 * Звіт — reports/db-<серія>.txt; з `PERF_DB_SKIP_VERSION=1` (лише для розробки) — без звірки
 * `/version` і лише в coverage/perf/. Код виходу: 0 — звіт є; 2 — не вдалося перевірити (брудне
 * дерево, немає звіту load, інший `/version`, збій інструмента, дані після звіту змінилися).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type postgres from 'postgres';

import { type App, composeApp } from '../../src/compose.ts';
import { connect } from '../../src/modules/storage/index.ts';
import { localSupabase } from '../supabase-env.ts';
import {
  type DataSummary,
  PERF_DB,
  type TripFixture,
  dataSummary,
  dbUrl,
  readFixtures,
  resetPerf,
} from './db.ts';
import { PERF_PASSWORD } from './users.ts';

/** Серії звітів `load-*`: `before2` / `after2` — крок усунення `get_trip` (spec-fix-02, п. 6). */
const SERIES = ['before', 'after', 'before2', 'after2'] as const;
type Series = (typeof SERIES)[number];
const isSeries = (value: string | undefined): value is Series =>
  SERIES.some((known) => known === value);
const REPORTS = 'docs/specs/lab5-perf-audit/reports';
/** Тека звітів режиму розробки: не в репо (C3), звіт без звірки не потрапляє в reports/. */
const DEV_REPORTS = 'coverage/perf';
const DEV = process.env.PERF_DB_SKIP_VERSION === '1';

/**
 * Рядок `/version` у звіті load (розд. 5.4). Формат пише load-report.ts треку load; оркестратор
 * звіряє цю регулярку під час злиття (013, п. 42).
 */
const LOAD_VERSION = /^# \/version: ([0-9a-f]{40})\s*$/m;
/** Стейдж не звіряється: його `/version` — SHA `main` чи деплою, а не локального образу. */
const LOAD_SCENARIOS = ['typical', 'stress'] as const;
/** Те, з чого збирається образ (розд. 3.1): зміни тут — код у процесі не той, що в HEAD. */
const IMAGE_PATHS = [
  'src',
  'packages',
  'db',
  'package.json',
  'package-lock.json',
  'tsconfig*.json',
  'Dockerfile',
  '.dockerignore',
];

/** Службовий запит postgres.js на кожному новому з'єднанні пулу — не SQL операції. */
const SERVICE_QUERY = /^\s*select b\.oid, b\.typarray\s+from pg_catalog\.pg_type\b/;
const UTILITY = /^\s*(begin|commit|rollback)\b/i;
const EXPLAINABLE = /^\s*(select|insert|update|delete|with)\b/i;

const OPS = [
  'get_trip',
  'get_balances',
  'get_settlements',
  'post_expense',
  'post_transfer',
] as const;
type Op = (typeof OPS)[number];

/** Тіла записів (013, п. 42): `equal` на всіх, 100 грн; переказ 50 грн. */
const EXPENSE_AMOUNT = 10_000;
const TRANSFER_AMOUNT = 5_000;

/** «Не вдалося перевірити» — код 2 (checks.md: помилка інструмента = провал). */
class Fail extends Error {}
/** Сигнал відкотити транзакцію повтору. */
class Rollback extends Error {}

interface Statement {
  readonly query: string;
  readonly parameters: readonly unknown[];
}

interface Undo {
  readonly text: string;
  readonly parameters: readonly string[];
  readonly note: string;
}

interface Step {
  readonly statement: Statement;
  /** Рядки `QUERY PLAN`; `undefined` — утиліта, без плану. */
  readonly plan: readonly string[] | undefined;
}

interface OpReport {
  readonly op: Op;
  readonly trip: string;
  readonly http: string;
  readonly undo: readonly Undo[];
  readonly steps: readonly Step[];
}

interface Target {
  readonly label: string;
  readonly trip: TripFixture;
  readonly email: string;
  readonly note: string;
}

interface Request {
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly expect: number;
  readonly body?: object;
  readonly key?: string;
}

function git(args: readonly string[]): string {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

function loadVersion(series: string): string {
  const files = LOAD_SCENARIOS.map((s) => join(REPORTS, `load-${series}-${s}.txt`)).filter((f) =>
    existsSync(f),
  );
  if (files.length === 0) {
    throw new Fail(
      `немає звіту load-${series}-typical|stress у ${REPORTS}: спершу npm run load -- ${series} ` +
        '(для розробки — PERF_DB_SKIP_VERSION=1)',
    );
  }
  const shas = new Set<string>();
  for (const file of files) {
    const sha = LOAD_VERSION.exec(readFileSync(file, 'utf8'))?.[1];
    if (sha === undefined) throw new Fail(`${file}: немає рядка «# /version: <sha>»`);
    shas.add(sha);
  }
  const [sha] = shas;
  if (sha === undefined || shas.size > 1) {
    throw new Fail(`звіти load-${series}-* мають різні /version: ${[...shas].join(', ')}`);
  }
  return sha;
}

/** Нижня медіана за кількістю витрат серед поїздок VU-власників; нічия — за id (013, п. 42). */
function typicalTarget(typical: { email: string; trips: TripFixture[] }[]): Target {
  const all = typical.flatMap((owner) => owner.trips.map((trip) => ({ trip, email: owner.email })));
  all.sort((a, b) => a.trip.expenses - b.trip.expenses || a.trip.id.localeCompare(b.trip.id));
  const pick = all[(all.length - 1) >> 1];
  if (pick === undefined) throw new Fail('у фікстурі немає поїздок VU-власників');
  return {
    label: 'типова',
    ...pick,
    note: `нижня медіана за кількістю витрат серед ${String(all.length)} поїздок VU-власників`,
  };
}

function request(op: Op, series: string, trip: TripFixture): Request {
  const base = `/trips/${trip.id}`;
  const [first, second] = trip.participantIds;
  if (first === undefined || second === undefined) {
    throw new Fail(`поїздка ${trip.id}: потрібно щонайменше двоє учасників`);
  }
  const key = `db-${series}-${op}`;
  switch (op) {
    case 'get_trip':
      return { method: 'GET', url: base, expect: 200 };
    case 'get_balances':
      return { method: 'GET', url: `${base}/balances`, expect: 200 };
    case 'get_settlements':
      return { method: 'GET', url: `${base}/settlements`, expect: 200 };
    case 'post_expense':
      return {
        method: 'POST',
        url: `${base}/expenses`,
        expect: 201,
        key,
        body: {
          payerId: first,
          amount: EXPENSE_AMOUNT,
          description: 'perf:db',
          split: { mode: 'equal', participantIds: trip.participantIds },
        },
      };
    case 'post_transfer':
      return {
        method: 'POST',
        url: `${base}/transfers`,
        expect: 201,
        key,
        body: { fromId: first, toId: second, amount: TRANSFER_AMOUNT },
      };
  }
}

/** Рядки, які створив запис `inject`: витрата чи переказ за id з відповіді, ключ (013, п. 41). */
function undoFor(op: Op, created: unknown, ownerId: string, key: string | undefined): Undo[] {
  if (op !== 'post_expense' && op !== 'post_transfer') return [];
  const id = (created as { id?: unknown } | undefined)?.id;
  if (typeof id !== 'string' || key === undefined) {
    throw new Fail(`${op}: у відповіді немає id створеного запису`);
  }
  return [
    op === 'post_expense'
      ? { text: 'delete from expenses where id = $1', parameters: [id], note: 'частки — каскадом' }
      : { text: 'delete from transfers where id = $1', parameters: [id], note: '' },
    {
      text: 'delete from idempotency_keys where owner_id = $1 and key = $2',
      parameters: [ownerId, key],
      note: '',
    },
  ];
}

/** У транзакції повтору (без коміту) і окремою транзакцією після ROLLBACK (з комітом). */
async function runUndo(sql: postgres.TransactionSql, undo: readonly Undo[]): Promise<void> {
  for (const u of undo) {
    const { count } = await sql.unsafe(u.text, [...u.parameters]);
    if (count !== 1) throw new Fail(`${u.text}: видалено ${String(count)} рядків, очікувався 1`);
  }
}

/** Повтор в одній транзакції: підготовка → EXPLAIN кожного запиту → ROLLBACK. */
async function replay(
  sql: postgres.Sql,
  statements: readonly Statement[],
  undo: readonly Undo[],
): Promise<Step[]> {
  const steps: Step[] = [];
  await sql
    .begin(async (tx) => {
      await runUndo(tx, undo);
      for (const statement of statements) {
        if (UTILITY.test(statement.query)) {
          steps.push({ statement, plan: undefined });
          continue;
        }
        if (!EXPLAINABLE.test(statement.query)) {
          throw new Fail(`невідомий тип запиту: ${statement.query.trim().slice(0, 80)}`);
        }
        const rows = await tx.unsafe<{ 'QUERY PLAN': string }[]>(
          `explain (analyze, buffers) ${statement.query}`,
          [...statement.parameters] as postgres.ParameterOrJSON<never>[],
        );
        steps.push({ statement, plan: rows.map((row) => row['QUERY PLAN']) });
      }
      throw new Rollback();
    })
    .catch((error: unknown) => {
      if (!(error instanceof Rollback)) throw error;
    });
  return steps;
}

function source(query: string): string {
  if (UTILITY.test(query) || /\bset_config\(/.test(query)) return 'storage/postgres/client.ts';
  if (/\bidempotency_keys\b/.test(query)) return 'storage/postgres/idempotency.ts';
  if (/\b(trips|participants|expenses|expense_shares|transfers)\b/.test(query)) {
    return 'packages/trip-store/src/store.ts';
  }
  return 'невідомо';
}

/** Рядок-підсумок плану: вузли, індекс чи Seq Scan, actual rows верхнього вузла, Execution Time. */
function summarize(plan: readonly string[]): string {
  const nodes = plan.flatMap((line, i) => {
    const node = (i === 0 ? /^(.*?)\s+\(cost=/ : /->\s+(.*?)\s+\(cost=/).exec(line)?.[1];
    return node === undefined ? [] : [node];
  });
  const seq = nodes.flatMap((n) => /^Seq Scan on (\S+)/.exec(n)?.[1] ?? []);
  const indexes = nodes.flatMap(
    (n) =>
      /^(?:Index Scan|Index Only Scan)(?: Backward)? using (\S+)/.exec(n)?.[1] ??
      /^Bitmap Index Scan on (\S+)/.exec(n)?.[1] ??
      [],
  );
  const access = [
    ...(indexes.length > 0 ? [`індекс ${[...new Set(indexes)].join(', ')}`] : []),
    ...(seq.length > 0 ? [`Seq Scan ${[...new Set(seq)].join(', ')}`] : []),
  ];
  const rows = /actual time=[\d.]+\.\.[\d.]+ rows=(\d+) loops=(\d+)/.exec(plan[0] ?? '');
  const time = plan.map((line) => /^Execution Time: ([\d.]+ ms)$/.exec(line)?.[1]).find(Boolean);
  return [
    `вузли: ${nodes.join('; ')}`,
    `доступ: ${access.length > 0 ? access.join('; ') : 'без читання таблиць'}`,
    `actual rows: ${rows === null ? '?' : `${rows[1] ?? '?'} (loops ${rows[2] ?? '?'})`}`,
    `Execution Time: ${time ?? '?'}`,
  ].join(' | ');
}

function sqlText(query: string): string[] {
  return query
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

function parameterList(parameters: readonly unknown[]): string {
  if (parameters.length === 0) return 'немає';
  return parameters
    .map((p, i) => {
      const value =
        p === null || p === undefined
          ? 'NULL'
          : typeof p === 'string'
            ? `'${p.replaceAll("'", "''")}'`
            : p instanceof Date
              ? `'${p.toISOString()}'`
              : JSON.stringify(p);
      return `$${String(i + 1)} = ${value}`;
    })
    .join(', ');
}

function summaryLine(s: DataSummary): string {
  const counts = Object.entries(s.counts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([table, n]) => `${table} ${String(n)}`)
    .join(', ');
  return `${counts}; суми: витрати ${s.sums.expenses}, частки ${s.sums.shares}`;
}

async function tableStats(sql: postgres.Sql): Promise<string[]> {
  const tables = await sql<{ name: string; bytes: string; pretty: string }[]>`
    select c.relname as name, pg_total_relation_size(c.oid)::text as bytes,
           pg_size_pretty(pg_total_relation_size(c.oid)) as pretty
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p')
     order by c.relname`;
  const lines = [`${'таблиця'.padEnd(20)} ${'count(*)'.padStart(12)}  pg_total_relation_size`];
  for (const t of tables) {
    const [row] = await sql<{ n: string }[]>`select count(*)::text as n from ${sql(t.name)}`;
    lines.push(`${t.name.padEnd(20)} ${(row?.n ?? '?').padStart(12)}  ${t.bytes} (${t.pretty})`);
  }
  return lines;
}

async function inject(
  app: App,
  method: 'GET' | 'POST',
  url: string,
  options: { token?: string; body?: object; key?: string } = {},
) {
  return app.server.inject({
    method,
    url,
    headers: {
      ...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
      ...(options.key === undefined ? {} : { 'idempotency-key': options.key }),
    },
    ...(options.body === undefined ? {} : { payload: options.body }),
  });
}

function renderOp(r: OpReport): string[] {
  const lines = [`## ${r.op} × ${r.trip}`, '', `HTTP: ${r.http}`, ''];
  if (r.undo.length > 0) {
    lines.push('[0] підготовка, без плану (ai/lab5/013, п. 41)');
    for (const u of r.undo) {
      lines.push(
        `    ${u.text} — ${parameterList(u.parameters)} → 1 рядок${u.note === '' ? '' : ` (${u.note})`}`,
      );
    }
    lines.push('');
  }
  for (const [i, step] of r.steps.entries()) {
    const { query, parameters } = step.statement;
    const head = `[${String(i + 1)}] ${source(query)}`;
    if (step.plan === undefined) {
      lines.push(`${head} — утиліта, без плану`, ...sqlText(query).map((l) => `    ${l}`), '');
      continue;
    }
    lines.push(
      head,
      ...sqlText(query).map((l) => `    ${l}`),
      `    Параметри: ${parameterList(parameters)}`,
      `    Підсумок: ${summarize(step.plan)}`,
      '    План:',
      ...step.plan.map((l) => `      ${l}`),
      '',
    );
  }
  return lines;
}

async function main(series: Series): Promise<number> {
  const head = git(['rev-parse', 'HEAD']);
  const dirty = git(['status', '--porcelain', '--', ...IMAGE_PATHS]);
  if (dirty !== '') {
    throw new Fail(`брудне дерево — код у процесі не той, що в HEAD (розд. 3.1):\n${dirty}`);
  }
  const expected = DEV ? undefined : loadVersion(series);

  console.log(`perf:db: скидання ${PERF_DB}`);
  const reset = await resetPerf();
  const fixtures = await readFixtures();
  const big = fixtures.bigTrips[1];
  if (big === undefined) throw new Fail('у фікстурі немає великої поїздки №2');
  const targets: Target[] = [
    typicalTarget(fixtures.typical),
    { label: 'велика №2', trip: big, email: fixtures.stress.email, note: 'bigTrips[1]' },
  ];

  const supabase = localSupabase();
  let capture: Statement[] | undefined;
  const app = await composeApp({
    env: {
      STORAGE: 'postgres',
      DATABASE_URL: dbUrl(PERF_DB),
      SUPABASE_URL: supabase.apiUrl,
      SUPABASE_ANON_KEY: supabase.anonKey,
      LOG_LEVEL: 'warn',
    },
    logStream: {
      write(line) {
        process.stderr.write(line);
      },
    },
    onQuery(query, parameters) {
      capture?.push({ query, parameters: [...parameters] });
    },
  });

  let version: string;
  let tables: string[];
  let before: DataSummary;
  const reports: OpReport[] = [];
  try {
    version = (await inject(app, 'GET', '/version')).json<{ version: string }>().version;
    if (expected !== undefined && version !== expected) {
      throw new Fail(
        `/version у процесі ${version} ≠ SHA образу зі звітів load-${series}-*: ${expected}`,
      );
    }
    const sql = connect({ url: dbUrl(PERF_DB), prepare: true, maxConnections: 1 });
    try {
      tables = await tableStats(sql);
      before = await dataSummary(PERF_DB);
      for (const target of targets) {
        const login = await inject(app, 'POST', '/auth/login', {
          body: { email: target.email, password: PERF_PASSWORD },
        });
        if (login.statusCode !== 200) {
          throw new Fail(`POST /auth/login ${target.email}: ${String(login.statusCode)}`);
        }
        const session = login.json<{ accessToken: string; user: { id: string } }>();
        for (const op of OPS) {
          const req = request(op, series, target.trip);
          capture = [];
          const res = await inject(app, req.method, req.url, {
            token: session.accessToken,
            ...(req.body === undefined ? {} : { body: req.body }),
            ...(req.key === undefined ? {} : { key: req.key }),
          });
          const statements = capture.filter((s) => !SERVICE_QUERY.test(s.query));
          capture = undefined;
          if (res.statusCode !== req.expect) {
            throw new Fail(
              `${req.method} ${req.url}: ${String(res.statusCode)}, очікувався ` +
                `${String(req.expect)}: ${res.body}`,
            );
          }
          const undo = undoFor(
            op,
            req.body === undefined ? undefined : res.json(),
            session.user.id,
            req.key,
          );
          let steps: Step[];
          try {
            steps = await replay(sql, statements, undo);
          } finally {
            // Закомічене inject прибирається й тоді, коли повтор упав (013, п. 41).
            if (undo.length > 0) await sql.begin((tx) => runUndo(tx, undo));
          }
          reports.push({
            op,
            trip: target.label,
            http: `${req.method} ${req.url} → ${String(res.statusCode)}; SQL: ${String(statements.length)}`,
            undo,
            steps,
          });
          console.log(`perf:db: ${op} × ${target.label} — ${String(statements.length)} SQL`);
        }
      }
    } finally {
      await sql.end({ timeout: 5 });
    }
  } finally {
    await app.close();
  }

  const after = await dataSummary(PERF_DB);
  const same = summaryLine(after) === summaryLine(before);
  const code = same ? 0 : 2;

  const command = `${DEV ? 'PERF_DB_SKIP_VERSION=1 ' : ''}npm run perf:db -- ${series}`;
  const lines = [
    `# Відтворити: ${command}`,
    ...(DEV
      ? [
          '# DEV-ONLY: PERF_DB_SKIP_VERSION=1 — /version не звірено, звіт не для reports/ (013, п. 42)',
        ]
      : []),
    `# HEAD: ${head}`,
    `# /version: ${version} (застосунок у процесі, inject; ` +
      `${expected === undefined ? 'звірку пропущено' : `= load-${series}-typical|stress`})`,
    `# Дані: база ${PERF_DB}, шаблон ${reset.template}, скидання ${reset.seconds.toFixed(1)} с`,
    `# Дані до: ${summaryLine(before)}`,
    `# Дані після: ${summaryLine(after)} — ${same ? 'збігаються' : 'НЕ ЗБІГАЮТЬСЯ'}`,
    `# Код виходу: ${String(code)}`,
    '# Рішення: ai/lab5/009, п. 29; ai/lab5/013, п. 41–42',
    '',
    '## Метод (architecture.md лаби 5, розд. 7)',
    '',
    '- Застосунок складено в процесі (composeApp, STORAGE=postgres) з onQuery(query, parameters);',
    '  кожна операція — server.inject з токеном власника поїздки (POST /auth/login).',
    '- Пойманий SQL операції повторено в одній транзакції з ROLLBACK: кожен',
    '  select/insert/update/delete — під EXPLAIN (ANALYZE, BUFFERS), тож запис виконується',
    '  по-справжньому, а наступні запити бачать його стан; BEGIN/COMMIT — утиліта, без плану.',
    '- Записи inject уже закомічено, тож у транзакції повтору їх спершу видалено (витрата чи',
    '  переказ — за id з відповіді, частки — каскадом; ключ — за власником і Idempotency-Key):',
    '  «підготовка, без плану». Після ROLLBACK ті самі видалення закомічено; плани — на стані',
    '  «до операції», дані після звіту — ті самі (ai/lab5/013, п. 41).',
    '- Параметри — значення, які postgres.js передає в debug-хук (рядки, числа, Date, NULL),',
    '  скопійовані в момент виклику: пізніше postgres.js серіалізує той самий масив на місці.',
    '  Повтор віддає їх postgres.js знову, тож типи виводяться так само, як в оригіналі.',
    "- Службовий запит postgres.js до pg_type на кожному новому з'єднанні пулу — не SQL",
    '  операції, у звіт не входить.',
    '- Повтор — одна транзакція read committed: рівень ізоляції й read only з BEGIN оригіналу',
    '  (findById) не відтворюються.',
    '- Відкладені FK (міграція 0003: платник, учасники часток і переказу) перевіряються лише на',
    '  COMMIT, тож на ROLLBACK їх у плані немає; невідкладені видно рядками «Trigger for',
    '  constraint».',
    '- Джерело SQL — за текстом запиту: set_config, BEGIN, COMMIT — client.ts (transaction());',
    '  idempotency_keys — idempotency.ts (src/modules/storage/postgres/); решта — пакет',
    '  @splittrip/trip-store (packages/trip-store/src/store.ts).',
    '',
    `## Таблиці (${PERF_DB} після скидання, до операцій)`,
    '',
    ...tables,
    '',
    '## Поїздки',
    '',
    ...targets.map(
      (t) =>
        `- ${t.label}: ${t.trip.id} — ${String(t.trip.expenses)} витрат, ` +
        `${String(t.trip.participantIds.length)} учасників; власник ${t.email} (${t.note})`,
    ),
    '',
    ...reports.flatMap(renderOp),
  ];

  const dir = DEV ? DEV_REPORTS : REPORTS;
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `db-${series}.txt`);
  writeFileSync(file, `${lines.join('\n')}\n`);
  console.log(`perf:db: звіт ${file} (код ${String(code)})`);
  if (!same) console.error('perf:db: дані після звіту не збігаються з даними до нього');
  return code;
}

const args = process.argv.slice(2);
const [series] = args;
if (args.length !== 1 || !isSeries(series)) {
  console.error(
    `Невідомі аргументи «${args.join(' ')}». Використання: npm run perf:db -- <before|after|before2|after2>`,
  );
  process.exit(2);
}
try {
  process.exitCode = await main(series);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`perf:db: не вдалося перевірити — ${message}`);
  if (!(error instanceof Fail)) console.error(error);
  process.exitCode = 2;
}
