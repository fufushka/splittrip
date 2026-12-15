/**
 * Розбір підсумку k6 (`summary.json` з `handleSummary`) і текст звітів `load-*`, `staging-*`
 * (architecture.md лаби 5, розд. 5.3, 5.4, 9; крит. 2, 3): повтори з медіаною й min–max,
 * операції, вердикт SLO.
 */
import { readFileSync } from 'node:fs';

export const OPS = [
  'get_trip',
  'get_balances',
  'get_settlements',
  'post_expense',
  'post_transfer',
] as const;

interface Metric {
  readonly values: Readonly<Record<string, number | undefined>>;
  readonly thresholds?: Readonly<Record<string, { readonly ok: boolean } | undefined>>;
}

export interface Summary {
  readonly metrics: Readonly<Record<string, Metric | undefined>>;
}

export function readSummary(path: string): Summary {
  return JSON.parse(readFileSync(path, 'utf8')) as Summary;
}

/** Рядок таблиці: запити, rps, p50/p95/p99 (мс), помилки (%). */
export interface Row {
  readonly requests: number;
  readonly rps: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly errors: number;
}

export interface Slo {
  readonly p95: number;
  readonly p99: number;
  readonly errors: number;
  readonly p95Ok: boolean;
  readonly p99Ok: boolean;
  readonly errorsOk: boolean;
  readonly ok: boolean;
}

export interface LoadStats {
  /** Повтори 1…N. */
  readonly windows: readonly Row[];
  /** Усе вікно виміру (`phase:measure`). */
  readonly whole: Row;
  readonly ops: readonly { readonly op: string; readonly row: Row }[];
  /** Лише для сценарію з порогами SLO (типовий). */
  readonly slo: Slo | undefined;
}

function metric(summary: Summary, name: string): Metric {
  const found = summary.metrics[name];
  if (found === undefined) throw new Error(`summary.json: немає підметрики ${name}`);
  return found;
}

function value(m: Metric, name: string, key: string): number {
  const found = m.values[key];
  if (found === undefined) throw new Error(`summary.json: ${name} без ${key}`);
  return found;
}

/** `http_req_failed` — Rate: `passes` — невдалі запити, `fails` — вдалі; разом — усі запити. */
function row(summary: Summary, tag: string, seconds: number): Row {
  const durationName = `http_req_duration{${tag}}`;
  const failedName = `http_req_failed{${tag}}`;
  const duration = metric(summary, durationName);
  const failed = metric(summary, failedName);
  const bad = value(failed, failedName, 'passes');
  const requests = bad + value(failed, failedName, 'fails');
  return {
    requests,
    rps: requests / seconds,
    p50: value(duration, durationName, 'med'),
    p95: value(duration, durationName, 'p(95)'),
    p99: value(duration, durationName, 'p(99)'),
    errors: requests === 0 ? 0 : (bad / requests) * 100,
  };
}

function threshold(summary: Summary, name: string, rule: string): boolean {
  const result = metric(summary, name).thresholds?.[rule];
  if (result === undefined) throw new Error(`summary.json: немає порогу ${name}: ${rule}`);
  return result.ok;
}

export interface StatsOptions {
  readonly repeats: number;
  readonly windowS: number;
  /** Чи має сценарій пороги SLO (крит. 3). */
  readonly slo: boolean;
}

export function loadStats(summary: Summary, options: StatsOptions): LoadStats {
  const { repeats, windowS } = options;
  const windows = Array.from({ length: repeats }, (_, i) =>
    row(summary, `win:${String(i + 1)}`, windowS),
  );
  const whole = row(summary, 'phase:measure', repeats * windowS);
  const ops = OPS.map((op) => ({ op, row: row(summary, `mop:${op}`, repeats * windowS) }));
  let slo: Slo | undefined;
  if (options.slo) {
    const p95Ok = threshold(summary, 'http_req_duration{phase:measure}', 'p(95)<=200');
    const p99Ok = threshold(summary, 'http_req_duration{phase:measure}', 'p(99)<=500');
    const errorsOk = threshold(summary, 'http_req_failed{phase:measure}', 'rate<0.01');
    slo = {
      p95: whole.p95,
      p99: whole.p99,
      errors: whole.errors,
      p95Ok,
      p99Ok,
      errorsOk,
      ok: p95Ok && p99Ok && errorsOk,
    };
  }
  return { windows, whole, ops, slo };
}

export const fmt = (n: number, digits = 1): string => n.toFixed(digits).replace('.', ',');

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const at = (i: number): number => sorted[i] ?? Number.NaN;
  return sorted.length % 2 === 1 ? at(mid) : (at(mid - 1) + at(mid)) / 2;
}

const COLUMNS = ['запитів', 'rps', 'p50, мс', 'p95, мс', 'p99, мс', 'помилки, %'] as const;

function cells(r: Row): string[] {
  return [String(r.requests), fmt(r.rps), fmt(r.p50), fmt(r.p95), fmt(r.p99), fmt(r.errors, 2)];
}

/** Перша колонка — ліворуч, решта — праворуч. */
export function table(rows: readonly (readonly string[])[]): string[] {
  const widths = (rows[0] ?? []).map((_, c) => Math.max(...rows.map((r) => r[c]?.length ?? 0)));
  return rows.map((r) =>
    r
      .map((cell, c) => (c === 0 ? cell.padEnd(widths[c] ?? 0) : cell.padStart(widths[c] ?? 0)))
      .join('  ')
      .trimEnd(),
  );
}

/** Медіана й min–max кожної колонки по повторах (крит. 2). */
function spread(windows: readonly Row[]): string[][] {
  const pick: ((r: Row) => number)[] = [
    (r) => r.requests,
    (r) => r.rps,
    (r) => r.p50,
    (r) => r.p95,
    (r) => r.p99,
    (r) => r.errors,
  ];
  const digits = [0, 1, 1, 1, 1, 2];
  const med = pick.map((f, i) => fmt(median(windows.map(f)), digits[i]));
  const range = pick.map((f, i) => {
    const values = windows.map(f);
    return `${fmt(Math.min(...values), digits[i])}–${fmt(Math.max(...values), digits[i])}`;
  });
  return [
    ['медіана', ...med],
    ['min–max', ...range],
  ];
}

export interface ReportHeader {
  /** Рядок 1: команда, що відтворює звіт. */
  readonly command: string;
  readonly head: string;
  readonly version: string;
  readonly image: string;
  readonly stand: string;
  readonly data: string;
  readonly code: number;
}

export interface ReportBody {
  /** Опис сценарію: VU, паузи, тривалість. */
  readonly scenario: string;
  readonly windowS: number;
  /** Рядки після таблиць: SLO-вердикт додається сам, тут — стрес чи прибирання стейджу. */
  readonly notes: readonly string[];
}

export function renderReport(header: ReportHeader, body: ReportBody, stats: LoadStats): string {
  const { windows, whole } = stats;
  const lines = [
    header.command,
    `# HEAD: ${header.head}`,
    `# /version: ${header.version}`,
    `# Образ: ${header.image}`,
    `# Стенд: ${header.stand}`,
    `# Дані: ${header.data}`,
    `# Код виходу: ${String(header.code)}`,
    '',
    `Сценарій: ${body.scenario}`,
    '',
  ];
  if (windows.length > 1) {
    lines.push(
      `Повтори (вікна по ${String(body.windowS)} с після прогріву 30 с; медіана й min–max — по повторах):`,
      ...table([
        ['повтор', ...COLUMNS],
        ...windows.map((r, i) => [String(i + 1), ...cells(r)]),
        ...spread(windows),
        [`1–${String(windows.length)} разом`, ...cells(whole)],
      ]),
    );
  } else {
    lines.push(
      `Вікно виміру (${String(body.windowS)} с після прогріву 30 с):`,
      ...table([
        ['вікно', ...COLUMNS],
        ['1', ...cells(whole)],
      ]),
    );
  }
  lines.push(
    '',
    'Операції (усе вікно виміру):',
    ...table([
      ['операція', 'запитів', 'частка, %', 'p50, мс', 'p95, мс', 'p99, мс', 'помилки, %'],
      ...stats.ops.map(({ op, row: r }) => [
        op,
        String(r.requests),
        fmt(whole.requests === 0 ? 0 : (r.requests / whole.requests) * 100),
        fmt(r.p50),
        fmt(r.p95),
        fmt(r.p99),
        fmt(r.errors, 2),
      ]),
    ]),
    '',
  );
  const { slo } = stats;
  if (slo === undefined) {
    lines.push('SLO: порогів немає (003, п. 15) — лише фіксуються цифри.');
  } else {
    const mark = (ok: boolean): string => (ok ? 'виконано' : 'ПОРУШЕНО');
    lines.push(
      `SLO типового (крит. 3; одне рішення на вікно 1–${String(windows.length)} разом, 009, п. 32):`,
      `  p95 = ${fmt(slo.p95)} мс (поріг ≤ 200) — ${mark(slo.p95Ok)}`,
      `  p99 = ${fmt(slo.p99)} мс (поріг ≤ 500) — ${mark(slo.p99Ok)}`,
      `  помилки = ${fmt(slo.errors, 2)}% (поріг < 1%) — ${mark(slo.errorsOk)}`,
      `  Вердикт: SLO ${slo.ok ? 'виконано' : 'ПОРУШЕНО'}`,
    );
  }
  if (body.notes.length > 0) lines.push('', ...body.notes);
  return `${lines.join('\n')}\n`;
}
