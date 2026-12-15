/**
 * `npm run profile -- <before|after> <typical|stress>` — профіль лаби 5 (spec, крит. 4;
 * architecture.md, розд. 6, 17; ADR-0031; C19): той самий стенд, дані й суміш, що в
 * `npm run load`, але застосунок з `--cpu-prof` і preload `probe.ts`; прогрів 30 с + один
 * повтор 60 с. Межі вікна — мітки `PERF_PHASE measure|end` від VU 1 (`k6/lib.js`) за годинником
 * виконавця k6, як і теги `phase`: на них — знімки `pg_stat_statements` і обрізка рядів probe та
 * `.cpuprofile`. Порогів SLO в профілі немає, тож код k6 99 (пороги типового) — не помилка.
 * Код: 0 — звіт записано; 2 — не вдалося перевірити (Docker, Supabase, збірка, `/version`, k6,
 * межі вікна, профіль, probe, прибирання). Звіт — `docs/specs/lab5-perf-audit/reports/`, сирі
 * файли (`.cpuprofile`, `probe.jsonl`, k6) — `coverage/perf/<серія>-<сценарій>-profile/`.
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { PERF_DB, openDb, readFixtures, resetPerf } from './db.ts';
import { loadStats, readSummary } from './load-report.ts';
import {
  type CpuProfile,
  type StatementsSnapshot,
  diffStatements,
  loadDependencyOwners,
  parseProbe,
  profileRange,
  renderProfileReport,
  snapshotStatements,
  summarizeCpuProfile,
  summarizeProbe,
  summarizeStatements,
} from './profile-report.ts';
import {
  type K6Result,
  PERF_DIR,
  type PhaseMark,
  STAND_URL,
  StandError,
  abortOnSignals,
  copyFromApp,
  perfPhase,
  prepareLocal,
  reason,
  removeStand,
  runK6,
  saveAppLog,
  startStand,
  stopApp,
} from './stand.ts';
import { PERF_PASSWORD } from './users.ts';

const USAGE = 'Використання: npm run profile -- <before|after> <typical|stress>';
const SERIES = ['before', 'after'] as const;
const SCENARIOS = ['typical', 'stress'] as const;
type Series = (typeof SERIES)[number];
type Scenario = (typeof SCENARIOS)[number];
const REPORTS = 'docs/specs/lab5-perf-audit/reports';
const RAW = 'coverage/perf';
/** Один повтор 60 с після прогріву 30 с (розд. 6; 009, п. 28). */
const REPEATS = 1;
const WINDOW_S = 60;
const PROBE = 'scripts/perf/probe.ts';
/** Куди V8 пише `.cpuprofile` і probe — `probe.jsonl` (`PERF_PROBE_DIR` за замовчуванням). */
const PROF_DIR = '/tmp/prof';
const PROBE_FILE = '/tmp/perf/probe.jsonl';
const NODE_ARGS = ['--cpu-prof', `--cpu-prof-dir=${PROF_DIR}`, '--import', `${PERF_DIR}/probe.ts`];
/** SIGTERM → `app.close()` → V8 пише профіль; запис під `--cpus=1` може тривати. */
const STOP_TIMEOUT_S = 60;
/** k6: пороги порушено — для профілю не помилка (розд. 5.3, 6). */
const K6_THRESHOLDS_FAILED = 99;
const MEASURE = 'http_req_duration{phase:measure}';

function fail(error: unknown): void {
  // Неочікувана помилка — зі стеком; помилка інструмента (`StandError`) — лише текст.
  const text = error instanceof Error && !(error instanceof StandError) ? error.stack : undefined;
  console.error(`npm run profile: не вдалося перевірити — ${text ?? reason(error)}`);
}

/** Межа вікна: epoch мітки k6 і знімок `pg_stat_statements`, запущений, щойно мітка прийшла. */
interface Bound {
  readonly epochMs: number;
  readonly snapshot: Promise<StatementsSnapshot>;
}

/** Запити, середня латентність і p95 вікна виміру (`phase:measure`) з `summary.json`. */
function k6Window(summaryPath: string): { requests: number; avgMs: number; p95Ms: number } {
  try {
    const summary = readSummary(summaryPath);
    const { whole } = loadStats(summary, { repeats: REPEATS, windowS: WINDOW_S, slo: false });
    const avgMs = summary.metrics[MEASURE]?.values.avg;
    if (avgMs === undefined) throw new Error(`немає ${MEASURE} avg`);
    return { requests: whole.requests, avgMs, p95Ms: whole.p95 };
  } catch (error) {
    throw new StandError(`summary.json: ${reason(error)}`, { cause: error });
  }
}

/** Єдиний `.cpuprofile`, який V8 записав у `dir` на виході застосунку. */
function cpuProfileIn(dir: string): string {
  let files: string[];
  try {
    files = readdirSync(dir).filter((file) => file.endsWith('.cpuprofile'));
  } catch (error) {
    throw new StandError(`немає ${PROF_DIR} застосунку: ${reason(error)}`, { cause: error });
  }
  const [file, ...rest] = files;
  if (file === undefined) throw new StandError(`застосунок не записав .cpuprofile у ${PROF_DIR}`);
  if (rest.length > 0) {
    throw new StandError(`у ${PROF_DIR} кілька .cpuprofile, очікувався один: ${files.join(', ')}`);
  }
  return join(dir, file);
}

async function main(series: Series, scenario: Scenario): Promise<number> {
  const facts = await prepareLocal();
  const name = `${series}-${scenario}`;
  const outDir = join(RAW, `${name}-profile`);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  console.log(`== profile ${name}: скидання бази ${PERF_DB} ==`);
  await resetPerf();
  const fixturesPath = join(outDir, 'fixtures.json');
  writeFileSync(fixturesPath, JSON.stringify(await readFixtures()));

  // Знімки pg_stat_statements — з бази `postgres`, де створене розширення (розд. 6).
  const admin = openDb('postgres');
  try {
    // З'єднання відкрите до k6, а розширення читається (П3) — інакше код 2 до виміру.
    await snapshotStatements(admin, PERF_DB);

    console.log(`== profile ${name}: стенд (--cpu-prof, probe) ==`);
    const version = await startStand(facts, {
      database: PERF_DB,
      nodeArgs: NODE_ARGS,
      files: [PROBE],
    });

    console.log(`== profile ${name}: k6 (прогрів 30 с + ${String(WINDOW_S)} с) ==`);
    const bounds = new Map<PhaseMark['phase'], Bound>();
    let k6: K6Result;
    try {
      k6 = await runK6({
        script: scenario,
        network: 'stand',
        env: { BASE_URL: STAND_URL, REPEATS: String(REPEATS) },
        secretEnv: { PERF_PASSWORD },
        files: [fixturesPath],
        outDir,
        onLine: (line) => {
          const mark = perfPhase(line);
          if (mark === undefined || bounds.has(mark.phase)) return;
          const snapshot = snapshotStatements(admin, PERF_DB);
          snapshot.catch(() => undefined); // Помилку отримає `await` нижче.
          bounds.set(mark.phase, { epochMs: mark.epochMs, snapshot });
        },
      });
    } finally {
      // SIGTERM → V8 пише профіль, probe дописує останній інтервал (розд. 6).
      const exit = await stopApp(STOP_TIMEOUT_S);
      console.log(`застосунок зупинено, код виходу ${String(exit)}`);
      await saveAppLog(join(outDir, 'app.log'));
    }
    if (k6.code !== 0 && k6.code !== K6_THRESHOLDS_FAILED) {
      throw new StandError(`k6 завершився з кодом ${String(k6.code)}`);
    }
    if (k6.summary === undefined) {
      throw new StandError(`k6 (код ${String(k6.code)}) не записав summary.json`);
    }
    const start = bounds.get('measure');
    const end = bounds.get('end');
    if (start === undefined || end === undefined) {
      throw new StandError('k6 не надрукував межі вікна PERF_PHASE measure/end (k6/lib.js)');
    }
    const [before, after] = await Promise.all([start.snapshot, end.snapshot]);

    const profileDir = join(outDir, 'prof');
    const probePath = join(outDir, 'probe.jsonl');
    await copyFromApp(PROF_DIR, profileDir);
    await copyFromApp(PROBE_FILE, probePath);
    await removeStand();

    const samples = parseProbe(readFileSync(probePath, 'utf8'));
    if (samples.length === 0) throw new StandError(`probe не записав жодного ряду (${PROBE_FILE})`);
    const profile = JSON.parse(readFileSync(cpuProfileIn(profileDir), 'utf8')) as CpuProfile;
    const range = profileRange(samples, start.epochMs, end.epochMs);
    const report = renderProfileReport({
      series,
      scenario,
      version,
      window: {
        t0Ms: start.epochMs,
        t1Ms: end.epochMs,
        seconds: (range.toUs - range.fromUs) / 1e6,
      },
      k6: k6Window(k6.summary),
      cpu: summarizeCpuProfile(profile, loadDependencyOwners(process.cwd()), range),
      sql: summarizeStatements(diffStatements(before, after)),
      probe: summarizeProbe(samples, start.epochMs, end.epochMs),
    });
    mkdirSync(REPORTS, { recursive: true });
    const path = `${REPORTS}/profile-${name}.txt`;
    writeFileSync(path, report);
    console.log(
      `\n${report}\nзвіт → ${path}; сирі файли — ${outDir}/ (k6: код ${String(k6.code)})`,
    );
    return 0;
  } finally {
    await admin.end({ timeout: 5 });
  }
}

const [series, scenario, ...extra] = process.argv.slice(2);
const isSeries = (value: string | undefined): value is Series =>
  SERIES.some((known) => known === value);
const isScenario = (value: string | undefined): value is Scenario =>
  SCENARIOS.some((known) => known === value);
let exitCode: number;
if (!isSeries(series) || !isScenario(scenario) || extra.length > 0) {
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
const meaning = ['звіт записано', '', 'не вдалося перевірити'];
console.log(`npm run profile: код виходу ${String(exitCode)} — ${meaning[exitCode] ?? ''}`);
process.exitCode = exitCode;
