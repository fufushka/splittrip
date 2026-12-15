/**
 * `npm run perf:compare` — звіт «до → після» лаби 5 (spec, крит. 12, 13; architecture.md,
 * розд. 14) у `reports/before-after.txt`: для типового й стресу — медіана й min–max p50, p95,
 * p99 і помилок по повторах «до» і «після» з підсумків k6
 * `coverage/perf/<серія>-<сценарій>/summary.json`; SHA серій — `# /version` звітів
 * `load-<серія>-<сценарій>.txt`. Вердикт крит. 13 — для сценарію з найгіршою медіаною p95
 * «до»: `max(p95 повторів після) < min(p95 повторів до)` (діапазони не перетинаються, 007,
 * п. 26) і метрика боттлнеку проти цілі spec-fix-01 (`SPEC_FIX_01`).
 *
 * Читаються лише теки `<серія>-<сценарій>`, тож демо C18 (`-cpus*`, 016, п. 44) і профіль
 * (`*-profile`) не потрапляють у порівняння. Код: 0 — крит. 13 виконано; 1 — не виконано;
 * 2 — не вдалося перевірити (немає файлів, різні дані «до» і «після» за `# Дані`, розбір).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { type Row, fmt, loadStats, median, readSummary, table } from './load-report.ts';

const USAGE = 'Використання: npm run perf:compare';
const SERIES = ['before', 'after'] as const;
type Series = (typeof SERIES)[number];
const SCENARIOS = ['typical', 'stress'] as const;
type Scenario = (typeof SCENARIOS)[number];
const REPORTS = 'docs/specs/lab5-perf-audit/reports';
const RAW = 'coverage/perf';
const OUTPUT = 'before-after.txt';
/** Методика серій, як у `load.ts` (spec «Стенд»): 5 повторів × 60 с. */
const REPEATS = 5;
const WINDOW_S = 60;
/** Лише для перевірки на синтетичних даних: корінь із `coverage/` і `docs/` замість `.`. */
const ROOT = process.env.PERF_COMPARE_ROOT ?? '.';

/** Збій інструмента — код 2. */
class CompareError extends Error {
  override readonly name = 'CompareError';
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Текст звіту з `reports/` лаби 5; немає файлу — код 2. */
function readReport(name: string, hint: string): string {
  const path = join(ROOT, REPORTS, name);
  if (!existsSync(path)) throw new CompareError(`немає ${REPORTS}/${name} — ${hint}`);
  return readFileSync(path, 'utf8');
}

// ---------------------------------------------------------------- метрика боттлнеку

/** Читає звіт `reports/<name>` (`guard.txt`, `profile-<серія>-<сценарій>.txt`); немає — код 2. */
type ReportReader = (name: string) => string;

/**
 * Метрика боттлнеку крит. 13 «до → після» проти цілі. Яка метрика й ціль — вирішує
 * spec-fix-01 (модуль, контракт, метрика); джерела — `reports/guard.txt` і/або
 * `reports/profile-<серія>-<сценарій>.txt` (формат — `renderProfileReport` у
 * `profile-report.ts`). Помилка в `read` — збій інструмента, код 2.
 */
interface BottleneckMetric {
  /** Назва з одиницею, як у spec-fix-01. */
  readonly name: string;
  /** Ціль словами, як у spec-fix-01. */
  readonly target: string;
  /** Звідки значення (файли `reports/`). */
  readonly source: string;
  readonly read: (series: Series, report: ReportReader) => number;
  readonly met: (before: number, after: number) => boolean;
}

/** spec-fix-01 ще не написано (його пише оркестратор після серії «до»): метрики й цілі немає. */
const SPEC_FIX_01: BottleneckMetric | undefined = undefined;

interface Verdict {
  readonly lines: readonly string[];
  /** `undefined` — ціль не задано, на код виходу не впливає. */
  readonly ok: boolean | undefined;
}

function bottleneck(metric: BottleneckMetric | undefined): Verdict {
  const title = 'Метрика боттлнеку «до → після» (крит. 13)';
  if (metric === undefined) {
    return {
      lines: [
        `${title}: ціль — spec-fix-01, ще не задано; на код виходу не впливає.`,
        '  Джерела після spec-fix-01: reports/guard.txt і/або reports/profile-<серія>-<сценарій>.txt.',
      ],
      ok: undefined,
    };
  }
  const report: ReportReader = (name) => readReport(name, 'спершу відповідна команда серії');
  const before = metric.read('before', report);
  const after = metric.read('after', report);
  if (!Number.isFinite(before) || !Number.isFinite(after)) {
    throw new CompareError(`метрика «${metric.name}»: не число (${metric.source})`);
  }
  const ok = metric.met(before, after);
  return {
    lines: [
      `${title}: ${metric.name} — ${fmt(before, 2)} → ${fmt(after, 2)}`,
      `  ціль (spec-fix-01): ${metric.target} — ${ok ? 'виконано' : 'НЕ ВИКОНАНО'}`,
      `  джерело: ${metric.source}`,
    ],
    ok,
  };
}

// ---------------------------------------------------------------- серії й сценарії

interface Run {
  /** `# /version` звіту `load-*` — SHA образу серії. */
  readonly version: string;
  /** `count(*)` і контрольна сума з `# Дані`: шаблон і тривалість скидання між серіями різні. */
  readonly data: string;
  readonly windows: readonly Row[];
}

interface Pair {
  readonly scenario: Scenario;
  readonly before: Run;
  readonly after: Run;
}

function header(text: string, file: string, key: string): string {
  const prefix = `# ${key}: `;
  const line = text.split(/\r?\n/).find((l) => l.startsWith(prefix));
  const value = line?.slice(prefix.length).trim() ?? '';
  if (value === '') throw new CompareError(`${REPORTS}/${file}: немає рядка «# ${key}»`);
  return value;
}

function readRun(series: Series, scenario: Scenario): Run {
  const name = `${series}-${scenario}`;
  const hint = `спершу npm run load -- ${series} ${scenario}`;
  const file = `load-${name}.txt`;
  const report = readReport(file, hint);
  const version = header(report, file, '/version').split(/\s/)[0] ?? '';
  const dataLine = header(report, file, 'Дані');
  const at = dataLine.indexOf('count(*):');
  if (at < 0) throw new CompareError(`${REPORTS}/${file}: «# Дані» без count(*)`);

  const summary = `${RAW}/${name}/summary.json`;
  if (!existsSync(join(ROOT, summary))) throw new CompareError(`немає ${summary} — ${hint}`);
  try {
    const stats = loadStats(readSummary(join(ROOT, summary)), {
      repeats: REPEATS,
      windowS: WINDOW_S,
      slo: false,
    });
    return { version, data: dataLine.slice(at), windows: stats.windows };
  } catch (error) {
    throw new CompareError(`${summary}: ${reason(error)}`, { cause: error });
  }
}

/** Усі чотири пари серія × сценарій; усі збої — одним повідомленням. */
function readPairs(): Pair[] {
  const errors: string[] = [];
  const pairs: Pair[] = [];
  for (const scenario of SCENARIOS) {
    const runs = SERIES.map((series) => {
      try {
        return readRun(series, scenario);
      } catch (error) {
        errors.push(reason(error));
        return undefined;
      }
    });
    const [before, after] = runs;
    if (before === undefined || after === undefined) continue;
    if (before.data !== after.data) {
      errors.push(
        `${scenario}: різні дані «до» і «після» (# Дані звітів load-*, крит. 12):\n` +
          `  до:    ${before.data}\n  після: ${after.data}`,
      );
      continue;
    }
    pairs.push({ scenario, before, after });
  }
  if (errors.length > 0) throw new CompareError(errors.join('\n'));
  return pairs;
}

// ---------------------------------------------------------------- звіт

const p95 = (run: Run): number[] => run.windows.map((r) => r.p95);

function spread(values: readonly number[], digits: number): [string, string] {
  const range = `${fmt(Math.min(...values), digits)}–${fmt(Math.max(...values), digits)}`;
  return [fmt(median(values), digits), range];
}

function scenarioLines(pair: Pair): string[] {
  const metrics: readonly [string, (r: Row) => number, number][] = [
    ['p50, мс', (r) => r.p50, 1],
    ['p95, мс', (r) => r.p95, 1],
    ['p99, мс', (r) => r.p99, 1],
    ['помилки, %', (r) => r.errors, 2],
  ];
  return [
    `Сценарій ${pair.scenario} — медіана й min–max по ${String(REPEATS)} повторах`,
    `Дані «до» = «після» (крит. 12): ${pair.before.data}`,
    ...table([
      ['', 'до: медіана', 'до: min–max', 'після: медіана', 'після: min–max'],
      ...metrics.map(([label, pick, digits]) => [
        label,
        ...spread(pair.before.windows.map(pick), digits),
        ...spread(pair.after.windows.map(pick), digits),
      ]),
    ]),
  ];
}

/** SHA серії: один на обидва сценарії або кожен окремо. */
function sha(pairs: readonly Pair[], series: Series): string {
  const shas = new Set(pairs.map((pair) => pair[series].version));
  if (shas.size === 1) return pairs[0]?.[series].version ?? '';
  return pairs.map((pair) => `${pair.scenario} ${pair[series].version}`).join(', ');
}

/** Крит. 13, p95: сценарій з найгіршою медіаною p95 «до»; за рівності — перший. */
function p95Verdict(pairs: readonly Pair[]): Verdict {
  const [worst] = [...pairs].sort((a, b) => median(p95(b.before)) - median(p95(a.before)));
  if (worst === undefined) throw new CompareError('немає жодного сценарію');
  const before = p95(worst.before);
  const after = p95(worst.after);
  const minBefore = Math.min(...before);
  const maxAfter = Math.max(...after);
  const ok = maxAfter < minBefore;
  const overlap = ok ? 'не перетинаються: виконано' : 'перетинаються: НЕ ВИКОНАНО';
  const list = (values: readonly number[]): string => values.map((v) => fmt(v)).join('; ');
  return {
    lines: [
      `Крит. 13 — p95 найважчого сценарію: ${worst.scenario} ` +
        `(найгірша медіана p95 «до»: ${fmt(median(before))} мс)`,
      `  p95 повторів «до», мс: ${list(before)}; min = ${fmt(minBefore)}`,
      `  p95 повторів «після», мс: ${list(after)}; max = ${fmt(maxAfter)}`,
      `  max(після) ${fmt(maxAfter)} ${ok ? '<' : '≥'} min(до) ${fmt(minBefore)} — діапазони ${overlap}`,
    ],
    ok,
  };
}

function compare(metric: BottleneckMetric | undefined): number {
  const pairs = readPairs();
  const latency = p95Verdict(pairs);
  const neck = bottleneck(metric);
  const ok = latency.ok === true && neck.ok !== false;
  const code = ok ? 0 : 1;
  const scope = neck.ok === undefined ? 'лише p95' : 'p95 і метрика боттлнеку';
  const lines = [
    '# Відтворити: npm run perf:compare',
    `# SHA «до»: ${sha(pairs, 'before')}`,
    `# SHA «після»: ${sha(pairs, 'after')}`,
    `# Повтори: ${RAW}/<серія>-<сценарій>/summary.json (теки -cpus* і *-profile не читаються)`,
    '# SHA і дані: рядки # /version і # Дані звітів load-<серія>-<сценарій>.txt',
    `# Код виходу: ${String(code)}`,
    '',
  ];
  for (const pair of pairs) lines.push(...scenarioLines(pair), '');
  lines.push(
    ...latency.lines,
    '',
    ...neck.lines,
    '',
    `Вердикт крит. 13 (${scope}): ${ok ? 'виконано' : 'НЕ ВИКОНАНО'}`,
  );
  const text = `${lines.join('\n')}\n`;
  mkdirSync(join(ROOT, REPORTS), { recursive: true });
  writeFileSync(join(ROOT, REPORTS, OUTPUT), text);
  console.log(`${text}\nзвіт → ${REPORTS}/${OUTPUT}`);
  return code;
}

function fail(error: unknown): void {
  // Збій інструмента (`CompareError`) — лише текст; неочікувана помилка — зі стеком.
  let text = reason(error);
  if (error instanceof Error && !(error instanceof CompareError)) text = error.stack ?? text;
  console.error(`npm run perf:compare: не вдалося перевірити — ${text}`);
}

let exitCode: number;
if (process.argv.length > 2) {
  console.error(USAGE);
  exitCode = 2;
} else {
  try {
    exitCode = compare(SPEC_FIX_01);
  } catch (error) {
    fail(error);
    exitCode = 2;
  }
}
const meaning = ['крит. 13 виконано', 'крит. 13 не виконано', 'не вдалося перевірити'];
console.log(`npm run perf:compare: код виходу ${String(exitCode)} — ${meaning[exitCode] ?? ''}`);
process.exitCode = exitCode;
