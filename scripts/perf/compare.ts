/**
 * `npm run perf:compare` — звіт «до → після» лаби 5 (spec, крит. 12, 13; architecture.md,
 * розд. 14) у `reports/before-after.txt`: для типового й стресу — медіана й min–max p50, p95,
 * p99 і помилок по повторах «до» і «після» з підсумків k6
 * `coverage/perf/<серія>-<сценарій>/summary.json`; SHA серій — `# /version` звітів
 * `load-<серія>-<сценарій>.txt`. Вердикт крит. 13 — для сценарію з найгіршою медіаною p95
 * «до»: `max(p95 повторів після) < min(p95 повторів до)` (діапазони не перетинаються, 007,
 * п. 26) і метрика боттлнеку проти цілі spec-fix-01, п. 7 (`SPEC_FIX_01`): рядків SQL на запит
 * у профілі стресу «після» ≤ 8 400 (`profile-<серія>-stress.txt`) і тест-захист — код 0 у
 * `guard.txt` (крит. 11).
 *
 * `npm run perf:compare -- 2` — крок усунення `get_trip` (spec-fix-02, п. 4–6) у
 * `reports/before-after2.txt`: серії `before2` / `after2`, лише стрес. Вердикт — основний
 * критерій (тест-захист: код 0 у `guard2.txt`) і додатковий (p95 `get_trip` «після» ≤ 0,5 ×
 * «до» — рядок `get_trip` операцій підсумку k6). Серії мають бути з одного стенда (`# Стенд`
 * звітів `load-*` однаковий), інакше — код 2.
 *
 * Читаються лише теки `<серія>-<сценарій>`, тож демо C18 (`-cpus*`, 016, п. 44) і профіль
 * (`*-profile`) не потрапляють у порівняння. Код: 0 — критерії виконано; 1 — не виконано;
 * 2 — не вдалося перевірити (немає файлів, різні дані «до» і «після» за `# Дані`, розбір).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  type LoadStats,
  type Row,
  fmt,
  loadStats,
  median,
  readSummary,
  table,
} from './load-report.ts';

const USAGE = 'Використання: npm run perf:compare [-- 2]';
/** Аргумент і суфікс серій кроку усунення `get_trip` (spec-fix-02 лаби 5, п. 6). */
const STEP_2 = '2';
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

/** Звіт `reports/<name>` (`guard.txt`, `profile-<серія>-stress.txt`); немає — код 2 з `hint`. */
type ReportReader = (name: string, hint: string) => string;

/** Умова цілі поза числом «до → після»: рядок звіту й чи виконано. */
interface Condition {
  readonly line: string;
  readonly ok: boolean;
}

/**
 * Метрика боттлнеку крит. 13 «до → після» проти цілі. Яка метрика й ціль — вирішує
 * spec-fix-01 (модуль, контракт, метрика); джерела — `reports/guard.txt` і
 * `reports/profile-<серія>-<сценарій>.txt` (формат — `renderProfileReport` у
 * `profile-report.ts`). Помилка в `read` чи `conditions` — збій інструмента, код 2.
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
  /** Решта умов цілі з інших звітів. */
  readonly conditions: (report: ReportReader) => readonly Condition[];
}

const GUARD_REF = 'крит. 11; spec-fix-01, п. 6';

/** Таблиця профілю, де лишається весь SQL — і в «після» (spec-fix-01, п. 7; 009, п. 30). */
const SQL_TABLE = 'SQL storage за портами';
/** spec-fix-01, п. 7: 16 806 → ≤ 8 400 рядків на запит (022). */
const ROWS_TARGET = 8400;

/**
 * «на запит» після «рядків» у рядку «разом» таблиці `SQL_TABLE` звіту профілю: клітинки
 * розділено щонайменше двома пробілами (`table` у `profile-report.ts`), колонку знаходить
 * рядок заголовка. Немає таблиці, колонки чи рядка — код 2.
 */
function sqlRowsPerRequest(text: string, file: string): number {
  const where = `${REPORTS}/${file}, «${SQL_TABLE}»`;
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((line) => line.startsWith(SQL_TABLE));
  if (at < 0) throw new CompareError(`${REPORTS}/${file}: немає таблиці «${SQL_TABLE}»`);
  const cells = (line: string): string[] => line.trim().split(/\s{2,}/);
  const titles = cells(lines[at + 1] ?? '');
  const column = titles.indexOf('рядків') + 1;
  if (column === 0 || titles[column] !== 'на запит') {
    throw new CompareError(`${where}: немає колонки «на запит» після «рядків»`);
  }
  const end = lines.findIndex((line, i) => i > at && line.trim() === '');
  const rows = lines.slice(at + 2, end < 0 ? undefined : end).map(cells);
  const value = rows.find((row) => row[0] === 'разом')?.[column];
  if (value === undefined) throw new CompareError(`${where}: немає рядка «разом»`);
  return Number(value);
}

/** Код виходу з `# Код виходу:` звіту `guard<крок>.txt` (`npm run perf:guard`). */
function guardCondition(report: ReportReader, step = '', ref = GUARD_REF): Condition {
  const file = `guard${step}.txt`;
  const hint = `спершу npm run perf:guard -- <sha-до>${step === '' ? '' : ` ${step}`}`;
  const code = header(report(file, hint), file, 'Код виходу');
  if (!/^[0-2]$/.test(code)) {
    throw new CompareError(`${REPORTS}/${file}: «# Код виходу: ${code}» — не 0, 1 чи 2`);
  }
  const ok = code === '0';
  return {
    line:
      `  тест-захист (${ref}): reports/${file} — код виходу ${code} ` +
      `(0 — «до» червоний на assert, HEAD зелений): ${ok ? 'виконано' : 'НЕ ВИКОНАНО'}`,
    ok,
  };
}

const SPEC_FIX_01: BottleneckMetric = {
  name: 'рядків SQL на запит у профілі стресу',
  target: `після ≤ ${String(ROWS_TARGET)} (п. 7; «до» — 16 807,8)`,
  source:
    'reports/profile-before-stress.txt, reports/profile-after-stress.txt — ' +
    `«${SQL_TABLE}», рядок «разом», колонка «на запит» після «рядків»`,
  read: (series, report) => {
    const file = `profile-${series}-stress.txt`;
    return sqlRowsPerRequest(report(file, `спершу npm run profile -- ${series} stress`), file);
  },
  met: (_before, after) => after <= ROWS_TARGET,
  conditions: (report) => [guardCondition(report)],
};

interface Verdict {
  readonly lines: readonly string[];
  readonly ok: boolean;
}

function bottleneck(metric: BottleneckMetric): Verdict {
  const title = 'Метрика боттлнеку «до → після» (крит. 13)';
  const report: ReportReader = readReport;
  const before = metric.read('before', report);
  const after = metric.read('after', report);
  if (!Number.isFinite(before) || !Number.isFinite(after)) {
    throw new CompareError(`метрика «${metric.name}»: не число (${metric.source})`);
  }
  const met = metric.met(before, after);
  const conditions = metric.conditions(report);
  return {
    lines: [
      `${title}: ${metric.name} — ${fmt(before, 2)} → ${fmt(after, 2)}`,
      `  ціль (spec-fix-01): ${metric.target} — ${met ? 'виконано' : 'НЕ ВИКОНАНО'}`,
      `  джерело: ${metric.source}`,
      ...conditions.map((condition) => condition.line),
    ],
    ok: met && conditions.every((condition) => condition.ok),
  };
}

// ---------------------------------------------------------------- серії й сценарії

interface Run {
  /** `# /version` звіту `load-*` — SHA образу серії. */
  readonly version: string;
  /** `count(*)` і контрольна сума з `# Дані`: шаблон і тривалість скидання між серіями різні. */
  readonly data: string;
  /** `# Стенд` звіту: CPU, Docker, k6, ліміти застосунку, примітка про емуляцію. */
  readonly stand: string;
  readonly windows: readonly Row[];
  /** Операції суміші за все вікно виміру — таблиця «Операції» звіту `load-*`. */
  readonly ops: LoadStats['ops'];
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

/** `step` — суфікс серії: `''` або `'2'` (`before2`, `after2`). */
function readRun(series: Series, scenario: Scenario, step = ''): Run {
  const name = `${series}${step}-${scenario}`;
  const hint = `спершу npm run load -- ${series}${step} ${scenario}`;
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
    return {
      version,
      data: dataLine.slice(at),
      stand: header(report, file, 'Стенд'),
      windows: stats.windows,
      ops: stats.ops,
    };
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

function compare(metric: BottleneckMetric): number {
  const pairs = readPairs();
  const latency = p95Verdict(pairs);
  const neck = bottleneck(metric);
  const ok = latency.ok && neck.ok;
  const code = ok ? 0 : 1;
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
    `Вердикт крит. 13 (p95 і метрика боттлнеку): ${ok ? 'виконано' : 'НЕ ВИКОНАНО'}`,
  );
  const text = `${lines.join('\n')}\n`;
  mkdirSync(join(ROOT, REPORTS), { recursive: true });
  writeFileSync(join(ROOT, REPORTS, OUTPUT), text);
  console.log(`${text}\nзвіт → ${REPORTS}/${OUTPUT}`);
  return code;
}

// ---------------------------------------------------------------- крок 2: get_trip

const GET_TRIP = 'get_trip';
/** spec-fix-02, п. 5: p95 `get_trip` у стресі «після» ≤ 0,5 × «до». */
const P95_RATIO = 0.5;
const OUTPUT_2 = 'before-after2.txt';

/** Серії `before2` / `after2`, стрес: ті самі дані й той самий стенд; усі збої — разом. */
function readStep2(): Pair {
  const errors: string[] = [];
  const [before, after] = SERIES.map((series) => {
    try {
      return readRun(series, 'stress', STEP_2);
    } catch (error) {
      errors.push(reason(error));
      return undefined;
    }
  });
  if (before !== undefined && after !== undefined) {
    if (before.data !== after.data) {
      errors.push(
        'різні дані «до» і «після» (# Дані звітів load-*, крит. 12):\n' +
          `  до:    ${before.data}\n  після: ${after.data}`,
      );
    }
    if (before.stand !== after.stand) {
      errors.push(
        'серії з різних стендів (# Стенд звітів load-*; spec-fix-02, п. 6):\n' +
          `  до:    ${before.stand}\n  після: ${after.stand}`,
      );
    }
  }
  if (errors.length > 0 || before === undefined || after === undefined) {
    throw new CompareError(errors.join('\n'));
  }
  return { scenario: 'stress', before, after };
}

/** Операції «до → після» за все вікно виміру — ті самі числа, що в таблиці «Операції» звітів. */
function opsLines(pair: Pair): string[] {
  const after = new Map(pair.after.ops.map(({ op, row }) => [op, row]));
  return [
    'Операції (усе вікно виміру), мс:',
    ...table([
      ['операція', 'до: p50', 'до: p95', 'після: p50', 'після: p95', 'p95 після / до'],
      ...pair.before.ops.map(({ op, row }) => {
        const next = after.get(op);
        if (next === undefined) throw new CompareError(`немає операції ${op} у серії «після»`);
        return [
          op,
          fmt(row.p50),
          fmt(row.p95),
          fmt(next.p50),
          fmt(next.p95),
          fmt(next.p95 / row.p95, 2),
        ];
      }),
    ]),
  ];
}

function getTripVerdict(pair: Pair): Verdict {
  const p95Of = (run: Run, label: string): number => {
    const value = run.ops.find(({ op }) => op === GET_TRIP)?.row.p95;
    if (value === undefined || !Number.isFinite(value) || value <= 0) {
      throw new CompareError(`немає p95 операції ${GET_TRIP} у серії «${label}»`);
    }
    return value;
  };
  const before = p95Of(pair.before, 'до');
  const after = p95Of(pair.after, 'після');
  const limit = P95_RATIO * before;
  const ok = after <= limit;
  return {
    lines: [
      `Додатковий критерій (spec-fix-02, п. 5): p95 ${GET_TRIP} у стресі — ` +
        `${fmt(before)} → ${fmt(after)} мс`,
      `  ціль: після ≤ ${fmt(P95_RATIO)} × до = ${fmt(limit)} мс; після / до = ` +
        `${fmt(after / before, 2)} — ${ok ? 'виконано' : 'НЕ ВИКОНАНО'}`,
    ],
    ok,
  };
}

/** Крок усунення `get_trip`: основний (тест-захист) і додатковий (p95) критерії spec-fix-02. */
function compareStep2(): number {
  const pair = readStep2();
  const guard = guardCondition(readReport, STEP_2, 'spec-fix-02, п. 4');
  const latency = getTripVerdict(pair);
  const ok = guard.ok && latency.ok;
  const code = ok ? 0 : 1;
  const text = `${[
    `# Відтворити: npm run perf:compare -- ${STEP_2}`,
    `# SHA «до»: ${pair.before.version}`,
    `# SHA «після»: ${pair.after.version}`,
    `# Стенд (той самий для обох серій): ${pair.before.stand}`,
    `# Повтори й операції: ${RAW}/<серія>-stress/summary.json, серії before2 і after2`,
    '# SHA, стенд і дані: рядки # /version, # Стенд і # Дані звітів load-<серія>-stress.txt',
    `# Код виходу: ${String(code)}`,
    '',
    ...scenarioLines(pair),
    '',
    ...opsLines(pair),
    '',
    'Основний критерій (spec-fix-02, п. 4): рядків db за запит для великої поїздки стільки ж, ' +
      'як для малої',
    guard.line,
    '',
    ...latency.lines,
    '',
    `Вердикт spec-fix-02 (п. 4 і п. 5): ${ok ? 'виконано' : 'НЕ ВИКОНАНО'}`,
  ].join('\n')}\n`;
  mkdirSync(join(ROOT, REPORTS), { recursive: true });
  writeFileSync(join(ROOT, REPORTS, OUTPUT_2), text);
  console.log(`${text}\nзвіт → ${REPORTS}/${OUTPUT_2}`);
  return code;
}

function fail(error: unknown): void {
  // Збій інструмента (`CompareError`) — лише текст; неочікувана помилка — зі стеком.
  let text = reason(error);
  if (error instanceof Error && !(error instanceof CompareError)) text = error.stack ?? text;
  console.error(`npm run perf:compare: не вдалося перевірити — ${text}`);
}

const cli = process.argv.slice(2);
const step2 = cli[0] === STEP_2;
let exitCode: number;
if (cli.length > 1 || (cli.length === 1 && !step2)) {
  console.error(USAGE);
  exitCode = 2;
} else {
  try {
    exitCode = step2 ? compareStep2() : compare(SPEC_FIX_01);
  } catch (error) {
    fail(error);
    exitCode = 2;
  }
}
const what = step2 ? 'критерії spec-fix-02' : 'крит. 13';
const meaning = [`${what} виконано`, `${what} не виконано`, 'не вдалося перевірити'];
console.log(`npm run perf:compare: код виходу ${String(exitCode)} — ${meaning[exitCode] ?? ''}`);
process.exitCode = exitCode;
