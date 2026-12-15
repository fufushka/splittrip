/**
 * `npm run load -- <before|after|before2|after2> [typical|stress|staging]` — навантаження лаби 5
 * однією командою, без `--cpu-prof` (spec, крит. 1–3, 14, 15; architecture.md, розд. 5, 9; ADR-0030;
 * C18). Без сценарію — типовий, потім стрес, кожен на щойно скинутій базі й новому процесі
 * застосунку. Код: 0 — SLO виконано чи порогів немає; 1 — SLO типового порушено; 2 — не
 * вдалося перевірити (Docker, Supabase, збірка, `/version`, k6, брудне дерево, прибирання).
 * Звіти — `docs/specs/lab5-perf-audit/reports/`, сирі результати — `coverage/perf/`.
 * Серії `before2` / `after2` — крок усунення `get_trip` (spec-fix-02, п. 6): лише локальні
 * сценарії; якщо Docker Engine емулює образ, звіт має про це примітку.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import postgres from 'postgres';

import { type DataSummary, PERF_DB, dbUrl, readFixtures, resetPerf } from './db.ts';
import { type LoadStats, loadStats, readSummary, renderReport } from './load-report.ts';
import {
  APP_MEMORY,
  K6_IMAGE,
  type K6Result,
  STAND_URL,
  type StandFacts,
  StandError,
  abortOnSignals,
  appCpus,
  emulationNote,
  fetchVersion,
  gitRev,
  hostFacts,
  interrupted,
  prepareLocal,
  reason,
  removeStand,
  runK6,
  saveAppLog,
  startStand,
} from './stand.ts';
import { PERF_PASSWORD } from './users.ts';

const USAGE =
  'Використання: npm run load -- <before|after|before2|after2> [typical|stress|staging] ' +
  '(staging — лише before|after)';
const SERIES = ['before', 'after', 'before2', 'after2'];
/** Стейдж міряється лише в серіях spec.md, крит. 14 (spec-fix-02, п. 6). */
const STAGE_SERIES = ['before', 'after'];
const LOCAL = ['typical', 'stress'] as const;
type Local = (typeof LOCAL)[number];
const SCENARIOS: readonly string[] = [...LOCAL, 'staging'];
const REPORTS = 'docs/specs/lab5-perf-audit/reports';
const RAW = 'coverage/perf';
const REPEATS = 5;
const WINDOW_S = 60;
const DEFAULT_CPUS = '1';
const STAGE_URL = 'https://splittrip-staging.onrender.com';
const STAGE_WINDOW_S = 120;
const STAGE_WAKE_MS = 120_000;
/** k6: пороги порушено (V [k6-thr]; 99 перевірено на k6 2.4.0, П8). */
const K6_THRESHOLDS_FAILED = 99;

const SCENARIO_TEXT: Readonly<Record<string, string>> = {
  typical:
    'типовий — 50 VU (VU i = власник i, його 5 поїздок), пауза 1–3 с; суміш 80/20; ' +
    'прогрів 30 с + 5 × 60 с (k6 constant-vus)',
  stress:
    'стрес — 5 VU без пауз, токен власника №51, велика поїздка №1; суміш 80/20; ' +
    'прогрів 30 с + 5 × 60 с (k6 constant-vus)',
  staging:
    'стейдж — 2 VU окремого користувача, пауза 1–3 с; суміш 80/20; прогрів 30 с + 120 с; ' +
    'setup: 2 поїздки × 4 учасники × 100 витрат через API (поза виміром)',
};

const fmt = (n: number, digits = 1): string => n.toFixed(digits).replace('.', ',');

function fail(error: unknown): void {
  // Неочікувана помилка — зі стеком; помилка інструмента (`StandError`) — лише текст.
  const text = error instanceof Error && !(error instanceof StandError) ? error.stack : undefined;
  console.error(`npm run load: не вдалося перевірити — ${text ?? reason(error)}`);
}

/** Код виходу сценарію з коду k6 і підсумку (розд. 5.3). */
function verdict(k6: K6Result, stats: LoadStats | undefined): number {
  if (stats === undefined) return 2;
  const sloBroken = stats.slo !== undefined && !stats.slo.ok;
  if (k6.code === 0 && !sloBroken) return 0;
  if (k6.code === K6_THRESHOLDS_FAILED && sloBroken) return 1;
  return 2;
}

function statsOf(k6: K6Result, repeats: number, windowS: number, slo: boolean) {
  if (k6.summary === undefined) {
    console.error(`k6 (код ${String(k6.code)}) не записав summary.json`);
    return undefined;
  }
  try {
    return loadStats(readSummary(k6.summary), { repeats, windowS, slo });
  } catch (error) {
    console.error(`k6 (код ${String(k6.code)}): ${reason(error)}`);
    return undefined;
  }
}

function writeReport(name: string, text: string): void {
  mkdirSync(REPORTS, { recursive: true });
  const path = `${REPORTS}/${name}`;
  writeFileSync(path, text);
  console.log(`\n${text}\nзвіт → ${path}`);
}

const dataLine = (template: string, seconds: number, summary: DataSummary): string =>
  `база ${PERF_DB}, шаблон ${template}, скидання ${fmt(seconds)} с; count(*): ` +
  Object.entries(summary.counts)
    .map(([table, n]) => `${table}=${String(n)}`)
    .join(', ') +
  `; контрольна сума: sum(expenses.amount)=${summary.sums.expenses}, ` +
  `sum(expense_shares.amount)=${summary.sums.shares}`;

async function countExpenses(tripId: string): Promise<number> {
  const sql = postgres(dbUrl(PERF_DB), { max: 1, onnotice: () => undefined });
  try {
    const [row] = await sql<{ n: number }[]>`
      select count(*)::int as n from expenses where trip_id = ${tripId}`;
    return row?.n ?? 0;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** Типовий чи стрес на локальному стенді (розд. 3, 5). */
async function runLocal(series: string, scenario: Local, facts: StandFacts): Promise<number> {
  const cpus = appCpus();
  // Демо відмови C18 з малим CPU (`ai/lab5/011`, п. 40) не перезаписує звіт серії.
  const suffix = cpus === DEFAULT_CPUS ? '' : `-cpus${cpus}`;
  const name = `${series}-${scenario}${suffix}`;
  const outDir = join(RAW, name);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  console.log(`== ${name}: скидання бази ${PERF_DB} ==`);
  const reset = await resetPerf();
  const fixtures = await readFixtures();
  const fixturesPath = join(outDir, 'fixtures.json');
  writeFileSync(fixturesPath, JSON.stringify(fixtures));

  console.log(`== ${name}: стенд ==`);
  const version = await startStand(facts, { database: PERF_DB });
  console.log(`== ${name}: k6 ==`);
  let k6: K6Result;
  try {
    k6 = await runK6({
      script: scenario,
      network: 'stand',
      env: { BASE_URL: STAND_URL, REPEATS: String(REPEATS) },
      secretEnv: { PERF_PASSWORD },
      files: [fixturesPath],
      outDir,
    });
  } finally {
    await saveAppLog(join(outDir, 'app.log'));
  }
  const stats = statsOf(k6, REPEATS, WINDOW_S, scenario === 'typical');
  const code = verdict(k6, stats);
  if (stats === undefined) return code;

  const notes: string[] = [];
  if (scenario === 'stress') {
    const { id, expenses } = fixtures.stress.trip;
    notes.push(
      `Велика поїздка ${id}: витрат на старті ${String(expenses)}, після серії ` +
        `${String(await countExpenses(id))} (записи накопичуються, 005, п. 23).`,
    );
  }
  notes.push(`k6: код ${String(k6.code)}; сирі результати — ${RAW}/${name}/.`);
  const emulation = emulationNote(facts);
  if (emulation !== undefined) {
    notes.push(
      `Примітка: ${emulation} — застосунок повільніший, ніж на рідній архітектурі; цифри ` +
        'порівнюють лише із серією того самого стенда (spec-fix-02, п. 6).',
    );
  }
  const env = cpus === DEFAULT_CPUS ? '' : `PERF_APP_CPUS=${cpus} `;
  const report = renderReport(
    {
      command: `# Відтворити: ${env}npm run load -- ${series} ${scenario}`,
      head: facts.sha,
      version,
      image: `${facts.image} (${facts.imageId.slice(0, 19)}, ${fmt(facts.imageBytes / 1e6, 0)} МБ), Dockerfile лаби 4`,
      stand:
        `CPU ${facts.cpu}, ядер ${String(facts.cores)}; Docker ${facts.docker}; ${facts.k6} ` +
        `(${K6_IMAGE}); застосунок --cpus=${cpus} --memory=${APP_MEMORY}` +
        (emulation === undefined ? '' : `; ${emulation}`),
      data: dataLine(reset.template, reset.seconds, reset.summary),
      code,
    },
    { scenario: SCENARIO_TEXT[scenario] ?? scenario, windowS: WINDOW_S, notes },
    stats,
  );
  writeReport(`load-${name}.txt`, report);
  return code;
}

/** Стейдж спить на Render Free: перший запит ~22 с (розд. 9, п. 1). */
async function wakeStage(): Promise<void> {
  console.log(`$ GET ${STAGE_URL}/ready (до ${String(STAGE_WAKE_MS / 1000)} с)`);
  const deadline = Date.now() + STAGE_WAKE_MS;
  while (Date.now() < deadline) {
    const status = await fetch(`${STAGE_URL}/ready`, {
      signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
    }).then(
      async (res) => {
        await res.arrayBuffer();
        return res.status;
      },
      () => undefined,
    );
    if (status === 200) return;
    await delay(2000);
  }
  throw new StandError(`стейдж: GET /ready не відповів 200 за ${String(STAGE_WAKE_MS / 1000)} с`);
}

interface Cleanup {
  /** Поїздок у `GET /trips` після teardown; `undefined` — перевірити не вдалося. */
  readonly left: number | undefined;
  readonly error?: string;
}

/**
 * Крит. 15: `GET /trips` тестового користувача має бути порожнім; залишки видаляються, але
 * прогін тоді — код 2 (розд. 9, п. 5).
 */
async function stageCleanup(email: string, password: string): Promise<Cleanup> {
  const call = (path: string, init: RequestInit = {}): Promise<Response> =>
    fetch(`${STAGE_URL}${path}`, { ...init, signal: AbortSignal.timeout(30_000) });
  try {
    const res = await call('/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    if (res.status !== 200)
      return { left: undefined, error: `POST /auth/login: ${String(res.status)}` };
    const { accessToken } = (await res.json()) as { accessToken: string };
    const headers = { authorization: `Bearer ${accessToken}` };
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor === null ? '' : `&cursor=${cursor}`;
      const page = await call(`/trips?limit=100${query}`, { headers });
      if (page.status !== 200)
        return { left: undefined, error: `GET /trips: ${String(page.status)}` };
      const body = (await page.json()) as { items: { id: string }[]; nextCursor: string | null };
      ids.push(...body.items.map((item) => item.id));
      cursor = body.nextCursor;
    } while (cursor !== null);
    for (const id of ids) {
      const del = await call(`/trips/${id}`, { method: 'DELETE', headers });
      console.error(`стейдж: залишок ${id} → DELETE ${String(del.status)}`);
    }
    return { left: ids.length };
  } catch (error) {
    return { left: undefined, error: reason(error) };
  }
}

/** Стейдж (розд. 9): лише контейнер k6 у мережі Docker за замовчуванням. */
async function runStaging(series: string): Promise<number> {
  const email = process.env.PERF_STAGE_EMAIL ?? '';
  const password = process.env.PERF_STAGE_PASSWORD ?? '';
  if (email === '' || password === '') {
    throw new StandError('стейдж: задайте PERF_STAGE_EMAIL і PERF_STAGE_PASSWORD у env');
  }
  const head = gitRev('HEAD');
  const expected = series === 'before' ? gitRev('origin/main') : head;
  const host = await hostFacts();
  await wakeStage();
  const version = await fetchVersion(STAGE_URL);
  if (version !== expected) {
    const ref = series === 'before' ? 'origin/main' : 'HEAD';
    throw new StandError(`стейдж: /version = ${version}, очікувався ${ref} = ${expected}`);
  }
  const name = `${series}-staging`;
  const outDir = join(RAW, name);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const deletes: string[] = [];
  let k6: K6Result;
  let cleanup: Cleanup;
  try {
    k6 = await runK6({
      script: 'staging',
      network: 'default',
      env: { BASE_URL: STAGE_URL, KEY_PREFIX: `${series}-${String(Date.now())}-` },
      secretEnv: { PERF_STAGE_EMAIL: email, PERF_STAGE_PASSWORD: password },
      outDir,
      onLine: (line) => {
        const status = /PERF_DELETE (\d+)/.exec(line)?.[1];
        if (status !== undefined) deletes.push(status);
      },
    });
  } finally {
    cleanup = await stageCleanup(email, password);
  }
  const stats = statsOf(k6, 1, STAGE_WINDOW_S, false);
  let code = verdict(k6, stats);
  if (cleanup.left !== 0) code = 2;
  if (stats === undefined) return code;

  const left =
    cleanup.left === undefined
      ? `перевірити не вдалося (${cleanup.error ?? '?'}) — код 2`
      : cleanup.left === 0
        ? 'items: [] — поїздок прогону не лишилось'
        : `лишилось ${String(cleanup.left)} → видалено, код 2`;
  const report = renderReport(
    {
      command: `# Відтворити: npm run load -- ${series} staging (потрібні PERF_STAGE_EMAIL, PERF_STAGE_PASSWORD)`,
      head,
      version: `${version} (= ${series === 'before' ? 'origin/main' : 'HEAD'})`,
      image: `стейдж ${STAGE_URL} (Render Free, образ GHCR з CI, ADR-0025)`,
      stand: `k6 з хоста: CPU ${host.cpu}, ядер ${String(host.cores)}; Docker ${host.docker}; ${host.k6} (${K6_IMAGE})`,
      data: 'setup створює 2 поїздки × 4 учасники × 100 витрат через API з Idempotency-Key (009, п. 28)',
      code,
    },
    {
      scenario: SCENARIO_TEXT.staging ?? 'staging',
      windowS: STAGE_WINDOW_S,
      notes: [
        'Прибирання (крит. 15):',
        `  teardown: DELETE /trips/:id → ${deletes.length === 0 ? 'немає' : deletes.join(', ')}`,
        `  GET /trips тестового користувача: ${left}`,
        `k6: код ${String(k6.code)}; сирі результати — ${RAW}/${name}/.`,
      ],
    },
    stats,
  );
  writeReport(`staging-${series}.txt`, report);
  return code;
}

async function main(series: string, scenario: string | undefined): Promise<number> {
  if (scenario === 'staging') return runStaging(series);
  appCpus(); // Хибне PERF_APP_CPUS — до збірки образу.
  const facts = await prepareLocal();
  let code = 0;
  const scenarios: readonly Local[] = scenario === undefined ? LOCAL : [scenario as Local];
  for (const current of scenarios) {
    if (interrupted()) return 2;
    try {
      code = Math.max(code, await runLocal(series, current, facts));
    } catch (error) {
      fail(error);
      code = 2;
    }
  }
  return code;
}

const [series, scenario, ...extra] = process.argv.slice(2);
let exitCode: number;
if (
  series === undefined ||
  !SERIES.includes(series) ||
  (scenario !== undefined && !SCENARIOS.includes(scenario)) ||
  (scenario === 'staging' && !STAGE_SERIES.includes(series)) ||
  extra.length > 0
) {
  console.error(USAGE);
  exitCode = 2;
} else {
  abortOnSignals();
  try {
    exitCode = await main(series, scenario);
  } catch (error) {
    fail(error);
    exitCode = 2;
  } finally {
    try {
      const removed = await removeStand();
      if (removed.length > 0) console.log(`прибрано: ${removed.join(', ')}`);
    } catch (error) {
      console.error(`прибирання: ${reason(error)}`);
      exitCode = 2;
    }
  }
}
const meaning = ['SLO виконано або порогів немає', 'SLO порушено', 'не вдалося перевірити'];
console.log(`npm run load: код виходу ${String(exitCode)} — ${meaning[exitCode] ?? ''}`);
process.exitCode = exitCode;
