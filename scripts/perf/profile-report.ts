/**
 * Розбір профілю для `npm run profile` (architecture.md лаби 5, розд. 6; ADR-0031): чисті
 * функції й рендер `reports/profile-<серія>-<сценарій>.txt`. Оркестратор
 * (`scripts/perf/profile.ts`) читає сирі файли й збирає `ProfileReportInput`:
 *
 * - `.cpuprofile` → `summarizeCpuProfile` — семпли вікна за модулями й топ функцій;
 * - `probe.jsonl` (`probe.ts`) → `parseProbe` → `summarizeProbe`, `profileRange`;
 * - два знімки `snapshotStatements` на межах вікна → `diffStatements` → `summarizeStatements`;
 * - підсумок k6 за вікно (запити, середня латентність, p95).
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import type postgres from 'postgres';

import type { ProbeSample } from './probe.ts';

export type { ProbeSample } from './probe.ts';

// ---------------------------------------------------------------- приписування модулям

/** Пряма залежність застосунку → модуль, якому C6 дозволяє її імпорт. */
export type DependencyOwners = ReadonlyMap<string, string>;

/** Корені без власника (розд. 6). `(idle)` — не CPU, тож не власник, а окремий підсумок. */
export const GC = 'GC';
export const PROGRAM = 'program';
export const COMPOSE_MAIN = 'compose/main';
/** Стек без жодного кадру, який можна приписати (лише `node:internal`, транзитивні пакети). */
export const UNOWNED = 'без власника';
const IDLE = '(idle)';
const ROOTS = new Map([
  ['(garbage collector)', GC],
  ['(program)', PROGRAM],
  ['(idle)', IDLE],
]);
const BUCKETS: readonly string[] = [GC, PROGRAM, COMPOSE_MAIN, UNOWNED];

interface DepcruiseRule {
  readonly from?: { readonly pathNot?: unknown };
  readonly to?: { readonly path?: unknown };
}

/**
 * Правила `<пакет>-only-in-<модуль>` з `.dependency-cruiser.cjs`: `to.path` —
 * `node_modules/<пакет>/`, `from.pathNot` — `^src/modules/<модуль>/`. Лише прямі залежності.
 */
export function dependencyOwners(
  config: { readonly forbidden?: readonly DepcruiseRule[] },
  directDependencies: readonly string[],
): DependencyOwners {
  const owners = new Map<string, string>();
  for (const rule of config.forbidden ?? []) {
    const to = rule.to?.path;
    const from = rule.from?.pathNot;
    if (typeof to !== 'string' || typeof from !== 'string') continue;
    const pkg = /^node_modules\/((?:@[^/]+\/)?[^/]+)\/$/.exec(to)?.[1];
    const module = /^\^src\/modules\/([^/]+)\/$/.exec(from)?.[1];
    if (pkg !== undefined && module !== undefined && directDependencies.includes(pkg)) {
      owners.set(pkg, module);
    }
  }
  return owners;
}

/** `dependencyOwners` з `.dependency-cruiser.cjs` і `dependencies` з `package.json` у `root`. */
export function loadDependencyOwners(root: string): DependencyOwners {
  const require = createRequire(import.meta.url);
  const config = require(resolve(root, '.dependency-cruiser.cjs')) as {
    readonly forbidden?: readonly DepcruiseRule[];
  };
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
    readonly dependencies?: Readonly<Record<string, string>>;
  };
  return dependencyOwners(config, Object.keys(pkg.dependencies ?? {}));
}

/** Шлях кадру від кореня застосунку: `dist/…`, `packages/…`, `node_modules/…`; інакше як є. */
export function framePath(url: string): string {
  const path = url.replace(/^file:\/\//, '');
  const at = path.search(/\/(dist|packages|node_modules)\//);
  return at === -1 ? path : path.slice(at + 1);
}

export interface CallFrame {
  readonly functionName: string;
  readonly url: string;
  /** Від 0, як у форматі V8. */
  readonly lineNumber: number;
  readonly columnNumber: number;
}

/**
 * Власник кадру (розд. 6) або `undefined` — кадр прозорий, рішення за кадром вище:
 * `node_modules/<пряма залежність>/` → модуль з C6 (найглибший `node_modules`, тож
 * транзитивний пакет прозорий); `dist/modules/<m>/` → `<m>`; `packages/<name>/` → `<name>`;
 * `dist/main.js`, `dist/compose.js` → `compose/main`; `node:*`, нативні кадри — прозорі.
 */
export function frameOwner(frame: CallFrame, owners: DependencyOwners): string | undefined {
  const root = frame.url === '' ? ROOTS.get(frame.functionName) : undefined;
  if (root !== undefined) return root;
  const path = framePath(frame.url);
  const deps = path.split('node_modules/');
  if (deps.length > 1) {
    const [scope = '', name = ''] = (deps.at(-1) ?? '').split('/');
    return owners.get(scope.startsWith('@') ? `${scope}/${name}` : scope);
  }
  const module = /^(?:dist\/modules|packages)\/([^/]+)\//.exec(path)?.[1];
  if (module !== undefined) return module;
  return /^dist\/(?:main|compose)\.js$/.test(path) ? COMPOSE_MAIN : undefined;
}

// ---------------------------------------------------------------- .cpuprofile

export interface CpuProfileNode {
  readonly id: number;
  readonly callFrame: CallFrame;
  readonly children?: readonly number[];
}

/** Формат `--cpu-prof` (Chrome DevTools); мітки — мкс монотонного годинника. */
export interface CpuProfile {
  readonly nodes: readonly CpuProfileNode[];
  readonly startTime: number;
  readonly endTime: number;
  readonly samples: readonly number[];
  readonly timeDeltas: readonly number[];
}

/** Межі вікна на шкалі `.cpuprofile`, мкс: `[fromUs, toUs)`. */
export interface ProfileRange {
  readonly fromUs: number;
  readonly toUs: number;
}

export interface FunctionCost {
  readonly functionName: string;
  /** `dist/modules/http/index.js:42`; `—` для нативних кадрів без URL. */
  readonly location: string;
  /** Власники семплів функції, за спаданням часу. */
  readonly owners: readonly string[];
  readonly ms: number;
}

export interface CpuSummary {
  /** Семпли вікна без `(idle)`, мс. */
  readonly cpuMs: number;
  readonly idleMs: number;
  /** Модуль (`<m>`, `<name>` пакета) або корінь (`GC`, `program`, …) → мс. */
  readonly byOwner: ReadonlyMap<string, number>;
  /** Топ-15 функцій за self-часом, без `(idle)` і `(root)`. */
  readonly top: readonly FunctionCost[];
}

const TOP_FUNCTIONS = 15;

/** Власник кожного вузла: перший кадр від вузла вгору, який можна приписати. */
function nodeOwners(profile: CpuProfile, owners: DependencyOwners): Map<number, string> {
  const parent = new Map<number, number>();
  const byId = new Map<number, CpuProfileNode>();
  for (const node of profile.nodes) {
    byId.set(node.id, node);
    for (const child of node.children ?? []) parent.set(child, node.id);
  }
  const result = new Map<number, string>();
  for (const node of profile.nodes) {
    const chain: number[] = [];
    let owner: string | undefined;
    for (let id: number | undefined = node.id; id !== undefined; id = parent.get(id)) {
      owner = result.get(id);
      if (owner !== undefined) break;
      chain.push(id);
      const frame = byId.get(id)?.callFrame;
      owner = frame === undefined ? undefined : frameOwner(frame, owners);
      if (owner !== undefined) break;
    }
    for (const id of chain) result.set(id, owner ?? UNOWNED);
  }
  return result;
}

function addTo(map: Map<string, number>, key: string, value: number): void {
  map.set(key, (map.get(key) ?? 0) + value);
}

/**
 * Self-час семплів вікна за власниками й функціями. Семпл триває до наступного (останній —
 * до `endTime`) і належить вікну, якщо почався в ньому; без `range` — увесь профіль.
 */
export function summarizeCpuProfile(
  profile: CpuProfile,
  owners: DependencyOwners,
  range: ProfileRange = { fromUs: -Infinity, toUs: Infinity },
): CpuSummary {
  const ownerOf = nodeOwners(profile, owners);
  const frames = new Map(profile.nodes.map((node) => [node.id, node.callFrame]));
  const byOwner = new Map<string, number>();
  const functions = new Map<string, { frame: CallFrame; owners: Map<string, number> }>();
  let idleUs = 0;
  let at = profile.startTime;
  const { samples, timeDeltas } = profile;
  for (let i = 0; i < samples.length; i++) {
    at += timeDeltas[i] ?? 0;
    const next = i + 1 < samples.length ? at + (timeDeltas[i + 1] ?? 0) : profile.endTime;
    const id = samples[i];
    if (id === undefined || at < range.fromUs || at >= range.toUs) continue;
    const us = Math.max(0, next - at);
    const owner = ownerOf.get(id) ?? UNOWNED;
    if (owner === IDLE) {
      idleUs += us;
      continue;
    }
    addTo(byOwner, owner, us);
    const frame = frames.get(id);
    if (frame === undefined || frame.functionName === '(root)') continue;
    const key = `${frame.functionName}|${frame.url}|${String(frame.lineNumber)}|${String(frame.columnNumber)}`;
    let entry = functions.get(key);
    if (entry === undefined) {
      entry = { frame, owners: new Map() };
      functions.set(key, entry);
    }
    addTo(entry.owners, owner, us);
  }
  const sum = (values: Iterable<number>) => [...values].reduce((a, b) => a + b, 0);
  const top = [...functions.values()]
    .map(({ frame, owners: split }): FunctionCost => ({
      functionName: frame.functionName === '' ? '(anonymous)' : frame.functionName,
      location: frame.url === '' ? '—' : `${framePath(frame.url)}:${String(frame.lineNumber + 1)}`,
      owners: [...split].sort((a, b) => b[1] - a[1]).map(([owner]) => owner),
      ms: sum(split.values()) / 1000,
    }))
    .sort((a, b) => b.ms - a.ms)
    .slice(0, TOP_FUNCTIONS);
  return {
    cpuMs: sum(byOwner.values()) / 1000,
    idleMs: idleUs / 1000,
    byOwner: new Map([...byOwner].map(([owner, us]) => [owner, us / 1000])),
    top,
  };
}

// ---------------------------------------------------------------- ряди probe

/** `probe.jsonl` → ряди; порожні рядки пропускаються. */
export function parseProbe(jsonl: string): ProbeSample[] {
  return jsonl
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as ProbeSample);
}

function median(values: readonly number[]): number {
  return percentile(values, 50);
}

/** Перцентиль за найближчим рангом; порожній ряд → `NaN`. */
function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)] ?? NaN;
}

/**
 * Epoch мс → монотонні мкс (шкала `.cpuprofile`, як `monoUs`). Зсув між годинниками не сталий:
 * у VM Docker Desktop синхронізація часу кроками відсуває epoch назад (~0,5 с кожні ~5 с, П8),
 * тож межа переводиться лінійною інтерполяцією між сусідніми рядами probe, а поза рядами — за
 * зсувом крайнього ряду.
 */
function monoAt(samples: readonly ProbeSample[], epochMs: number): number {
  const rows = [...samples].sort((a, b) => a.monoUs - b.monoUs);
  const at = rows.findIndex((s) => s.tMs >= epochMs);
  const next = rows[at];
  const prev = rows[at - 1];
  if (next !== undefined && prev !== undefined && next.tMs > prev.tMs) {
    const share = (epochMs - prev.tMs) / (next.tMs - prev.tMs);
    return prev.monoUs + share * (next.monoUs - prev.monoUs);
  }
  const edge = next ?? rows.at(-1);
  return edge === undefined ? NaN : edge.monoUs + (epochMs - edge.tMs) * 1000;
}

/** Вікно `[t0Ms, t1Ms)` (epoch мс) на шкалі `.cpuprofile` за рядами probe (`monoAt`). */
export function profileRange(
  samples: readonly ProbeSample[],
  t0Ms: number,
  t1Ms: number,
): ProfileRange {
  return { fromUs: monoAt(samples, t0Ms), toUs: monoAt(samples, t1Ms) };
}

export interface ProbeSummary {
  /** Секунд (рядів probe) у вікні. */
  readonly seconds: number;
  /** CPU процесу (`cpuUsage`, user + system) за вікно, мс. */
  readonly cpuMs: number;
  readonly eluMean: number;
  /** p95 посекундних ELU. */
  readonly eluP95: number;
  /** Затримка event loop, мс (значення гістограми − роздільність): медіана посекундних p50. */
  readonly eldP50Ms: number;
  /** Медіана посекундних p99. */
  readonly eldP99Ms: number;
  /** Найбільша за вікно. */
  readonly eldMaxMs: number;
  readonly eldResolutionMs: number;
  readonly peakRssBytes: number;
  readonly peakHeapUsedBytes: number;
}

/** Ряди, чия середина інтервалу в `[t0Ms, t1Ms)` (epoch мс). */
export function summarizeProbe(
  samples: readonly ProbeSample[],
  t0Ms: number,
  t1Ms: number,
): ProbeSummary {
  const inside = samples.filter((s) => {
    const middle = s.tMs - s.dtMs / 2;
    return middle >= t0Ms && middle < t1Ms;
  });
  const delay = (pick: (s: ProbeSample) => number | null) =>
    inside.flatMap((s) => {
      const value = pick(s);
      return value === null ? [] : [Math.max(0, value - s.eldResolutionMs)];
    });
  const elu = inside.map((s) => s.elu);
  return {
    seconds: inside.length,
    cpuMs: inside.reduce((acc, s) => acc + s.cpuUserUs + s.cpuSystemUs, 0) / 1000,
    eluMean: elu.reduce((a, b) => a + b, 0) / elu.length,
    eluP95: percentile(elu, 95),
    eldP50Ms: median(delay((s) => s.eldP50Ms)),
    eldP99Ms: median(delay((s) => s.eldP99Ms)),
    eldMaxMs: Math.max(...delay((s) => s.eldMaxMs)),
    eldResolutionMs: inside[0]?.eldResolutionMs ?? NaN,
    peakRssBytes: Math.max(...inside.map((s) => s.rssBytes)),
    peakHeapUsedBytes: Math.max(...inside.map((s) => s.heapUsedBytes)),
  };
}

// ---------------------------------------------------------------- pg_stat_statements

export interface StatementStats {
  /** `userid:queryid:toplevel` — ключ запису в межах бази. */
  readonly key: string;
  readonly query: string;
  readonly calls: number;
  readonly totalExecTimeMs: number;
  readonly rows: number;
}

export interface StatementsSnapshot {
  readonly database: string;
  readonly statements: readonly StatementStats[];
}

/**
 * Знімок `extensions.pg_stat_statements` для бази `database` (фільтр за `dbid`). `sql` —
 * з'єднання з базою, де створене розширення (`postgres`); статистику не скидає.
 */
export async function snapshotStatements(
  sql: postgres.Sql,
  database: string,
): Promise<StatementsSnapshot> {
  const rows = await sql<
    { key: string; query: string; calls: number; total_exec_time: number; rows: number }[]
  >`
    select s.userid::text || ':' || s.queryid::text || ':' || s.toplevel::text as key,
           s.query, s.calls::float8 as calls, s.total_exec_time, s.rows::float8 as rows
      from extensions.pg_stat_statements s
      join pg_database d on d.oid = s.dbid
     where d.datname = ${database}`;
  return {
    database,
    statements: rows.map((row) => ({
      key: row.key,
      query: row.query,
      calls: row.calls,
      totalExecTimeMs: row.total_exec_time,
      rows: row.rows,
    })),
  };
}

export interface StatementsDiff {
  readonly database: string;
  /** Лише записи з викликами між знімками. */
  readonly statements: readonly StatementStats[];
  /**
   * Записи, чиї лічильники зменшилися (витіснення чи скидання між знімками): узято значення
   * другого знімка, тож їх час за вікно може бути неповним.
   */
  readonly recreated: number;
}

export function diffStatements(
  before: StatementsSnapshot,
  after: StatementsSnapshot,
): StatementsDiff {
  const old = new Map(before.statements.map((s) => [s.key, s]));
  let recreated = 0;
  const statements = after.statements.flatMap((s): StatementStats[] => {
    const prev = old.get(s.key);
    if (prev !== undefined && s.calls < prev.calls) {
      recreated++;
      return [s];
    }
    const calls = s.calls - (prev?.calls ?? 0);
    if (calls === 0) return [];
    return [
      {
        ...s,
        calls,
        totalExecTimeMs: s.totalExecTimeMs - (prev?.totalExecTimeMs ?? 0),
        rows: s.rows - (prev?.rows ?? 0),
      },
    ];
  });
  return { database: after.database, statements, recreated };
}

/** Порти, чий SQL виконує `storage` (009, п. 30); `other` — текст не впізнано. */
export type StoragePort = 'trips' | 'idempotency' | 'transaction' | 'other';

export const PORT_LABELS: Readonly<Record<StoragePort, string>> = {
  trips: 'репозиторій поїздок',
  idempotency: 'ключі ідемпотентності',
  transaction: 'транзакція',
  other: 'інше',
};

/**
 * Порт за текстом (нормалізованим `pg_stat_statements`), з `src/modules/storage/postgres/`:
 * `client.ts` — `begin`/`commit`/`rollback` транзакції й `set_config` таймаутів;
 * `idempotency.ts` — `idempotency_keys`; таблиці агрегату поїздки — пакет
 * `@splittrip/trip-store` (`packages/trip-store/src/store.ts`).
 */
export function classifyStatement(query: string): StoragePort {
  const text = query.replace(/\s+/g, ' ').trim().toLowerCase();
  if (/^(begin|commit|rollback)\b/.test(text) || /\bset_config\s*\(/.test(text)) {
    return 'transaction';
  }
  if (/\bidempotency_keys\b/.test(text)) return 'idempotency';
  if (/\b(trips|participants|expenses|expense_shares|transfers)\b/.test(text)) return 'trips';
  return 'other';
}

export interface PortTotals {
  readonly calls: number;
  readonly rows: number;
  readonly totalExecTimeMs: number;
}

export interface SqlSummary {
  readonly database: string;
  readonly ports: Readonly<Record<StoragePort, PortTotals>>;
  readonly recreated: number;
}

export function summarizeStatements(diff: StatementsDiff): SqlSummary {
  const ports: Record<StoragePort, PortTotals> = {
    trips: { calls: 0, rows: 0, totalExecTimeMs: 0 },
    idempotency: { calls: 0, rows: 0, totalExecTimeMs: 0 },
    transaction: { calls: 0, rows: 0, totalExecTimeMs: 0 },
    other: { calls: 0, rows: 0, totalExecTimeMs: 0 },
  };
  for (const s of diff.statements) {
    const port = classifyStatement(s.query);
    const sum = ports[port];
    ports[port] = {
      calls: sum.calls + s.calls,
      rows: sum.rows + s.rows,
      totalExecTimeMs: sum.totalExecTimeMs + s.totalExecTimeMs,
    };
  }
  return { database: diff.database, ports, recreated: diff.recreated };
}

// ---------------------------------------------------------------- рендер звіту

export interface ProfileReportInput {
  readonly series: 'before' | 'after';
  readonly scenario: 'typical' | 'stress';
  /** Відповідь `GET /version` застосунку — SHA коміту образу. */
  readonly version: string;
  /**
   * Вікно виміру: мітки `PERF_PHASE measure` і `PERF_PHASE end` з логу k6 (epoch мс) і його
   * тривалість за монотонним годинником (`profileRange`) — шкала виконавця k6: різниця epoch
   * у VM Docker Desktop коротша через кроки синхронізації часу (П8).
   */
  readonly window: { readonly t0Ms: number; readonly t1Ms: number; readonly seconds: number };
  /** k6 за вікно (`phase:measure`): запити й `http_req_duration`. */
  readonly k6: { readonly requests: number; readonly avgMs: number; readonly p95Ms: number };
  readonly cpu: CpuSummary;
  /** Увесь SQL бази застосунку — `storage` (C6; 009, п. 30). */
  readonly sql: SqlSummary;
  readonly probe: ProbeSummary;
}

const STORAGE = 'storage';
const PORTS: readonly StoragePort[] = ['trips', 'idempotency', 'transaction', 'other'];
const MIB = 1024 * 1024;

const fixed = (value: number, digits: number): string =>
  Number.isFinite(value) ? value.toFixed(digits) : '—';
const percent = (part: number, whole: number): string => `${fixed((100 * part) / whole, 1)}%`;

/** Таблиця з вирівнюванням: `align[i]` — `l` чи `r` для колонки `i`. */
function table(align: string, rows: readonly (readonly string[])[]): string[] {
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, i) => {
      widths[i] = Math.max(widths[i] ?? 0, cell.length);
    });
  }
  return rows.map((row) =>
    row
      .map((cell, i) =>
        align[i] === 'r' ? cell.padStart(widths[i] ?? 0) : cell.padEnd(widths[i] ?? 0),
      )
      .join('  ')
      .trimEnd(),
  );
}

export function renderProfileReport(input: ProfileReportInput): string {
  const { series, scenario, window, k6, cpu, sql, probe } = input;
  const perRequest = (ms: number) => fixed(ms / k6.requests, 3);
  const { seconds } = window;
  const lines: string[] = [
    `# Відтворити: npm run profile -- ${series} ${scenario}`,
    `# /version: ${input.version}`,
    `# Вікно: ${new Date(window.t0Ms).toISOString()} – ${new Date(window.t1Ms).toISOString()} ` +
      `(${fixed(seconds, 1)} с); запитів k6: ${String(k6.requests)} ` +
      `(${fixed(k6.requests / seconds, 1)}/с); латентність k6: середня ${fixed(k6.avgMs, 3)} мс`,
    '',
    `Топ-${String(TOP_FUNCTIONS)} функцій за self-часом ` +
      `(.cpuprofile у вікні: CPU ${fixed(cpu.cpuMs, 1)} мс, (idle) ${fixed(cpu.idleMs, 1)} мс; % — від CPU)`,
    ...table('rllllrr', [
      ['#', 'функція', 'файл:рядок', 'модуль', 'мс', '%'],
      ...cpu.top.map((f, i) => [
        String(i + 1),
        f.functionName,
        f.location,
        f.owners.slice(0, 2).join('/') + (f.owners.length > 2 ? '/…' : ''),
        fixed(f.ms, 1),
        percent(f.ms, cpu.cpuMs),
      ]),
    ]),
  ];

  const sqlMs = (port: StoragePort) => sql.ports[port].totalExecTimeMs;
  const storageSqlMs = PORTS.reduce((acc, port) => acc + sqlMs(port), 0);
  const modules = [...new Set([...cpu.byOwner.keys(), STORAGE])].filter(
    (owner) => !BUCKETS.includes(owner),
  );
  const cost = (owner: string) =>
    (cpu.byOwner.get(owner) ?? 0) + (owner === STORAGE ? storageSqlMs : 0);
  modules.sort((a, b) => cost(b) - cost(a));
  const accounted = cpu.cpuMs + storageSqlMs;
  const waitMs = k6.avgMs - accounted / k6.requests;
  const row = (owner: string) => {
    const cpuMs = cpu.byOwner.get(owner) ?? 0;
    const total = cost(owner) / k6.requests;
    return [
      owner,
      perRequest(cpuMs),
      owner === STORAGE ? perRequest(storageSqlMs) : '—',
      fixed(total, 3),
      percent(total, k6.avgMs),
    ];
  };
  lines.push(
    '',
    `Модулі, мс на запит (CPU — .cpuprofile, SQL — pg_stat_statements; частка — від середньої ` +
      `латентності k6 ${fixed(k6.avgMs, 3)} мс)`,
    ...table('lrrrr', [
      ['модуль', 'CPU', 'SQL', 'разом', 'частка'],
      ...modules.map(row),
      ...BUCKETS.filter((owner) => cpu.byOwner.has(owner)).map(row),
      ['очікування (залишок)', '', '', fixed(waitMs, 3), percent(waitMs, k6.avgMs)],
      ['разом = середня латентність', '', '', fixed(k6.avgMs, 3), '100.0%'],
    ]),
  );

  const portRow = (label: string, totals: PortTotals) => [
    label,
    String(totals.calls),
    fixed(totals.calls / k6.requests, 2),
    String(totals.rows),
    fixed(totals.rows / k6.requests, 1),
    fixed(totals.totalExecTimeMs, 1),
    perRequest(totals.totalExecTimeMs),
  ];
  const all = PORTS.reduce<PortTotals>(
    (acc, port) => ({
      calls: acc.calls + sql.ports[port].calls,
      rows: acc.rows + sql.ports[port].rows,
      totalExecTimeMs: acc.totalExecTimeMs + sql.ports[port].totalExecTimeMs,
    }),
    { calls: 0, rows: 0, totalExecTimeMs: 0 },
  );
  lines.push(
    '',
    `SQL ${STORAGE} за портами (база ${sql.database}: різниця знімків pg_stat_statements на межах вікна)`,
    ...table('lrrrrrr', [
      ['порт', 'викликів', 'на запит', 'рядків', 'на запит', 'мс', 'мс/запит'],
      ...PORTS.map((port) => portRow(PORT_LABELS[port], sql.ports[port])),
      portRow('разом', all),
    ]),
  );
  if (sql.recreated > 0) {
    lines.push(
      `Увага: ${String(sql.recreated)} записів pg_stat_statements між знімками витіснено чи ` +
        'скинуто — їх час за вікно неповний.',
    );
  }
  lines.push(
    'Примітка: COMMIT майже не потрапляє в pg_stat_statements — postgres.js шле його як ' +
      'іменований prepared statement без queryId, тож час COMMIT (скидання WAL) лишається в ' +
      '«очікуванні (залишок)», а не в порту «транзакція».',
  );

  const cpuPerRequest = probe.cpuMs / k6.requests;
  lines.push(
    '',
    'CPU проти очікування',
    `CPU процесу (cpuUsage, user + system): ${fixed(probe.cpuMs, 1)} мс за вікно = ` +
      `${fixed(cpuPerRequest, 3)} мс/запит — ${percent(cpuPerRequest, k6.avgMs)} середньої ` +
      `латентності; решта ${fixed(k6.avgMs - cpuPerRequest, 3)} мс — очікування`,
    `ELU: середнє ${fixed(probe.eluMean, 3)}, p95 секунд ${fixed(probe.eluP95, 3)} ` +
      `(секунд у вікні: ${String(probe.seconds)})`,
    `Затримка event loop, мс (значення гістограми − роздільність ${fixed(probe.eldResolutionMs, 0)} мс): ` +
      `p50 ${fixed(probe.eldP50Ms, 2)}, p99 ${fixed(probe.eldP99Ms, 2)} — медіани посекундних; ` +
      `max ${fixed(probe.eldMaxMs, 2)}`,
    `Пік пам'яті у вікні: rss ${fixed(probe.peakRssBytes / MIB, 1)} МіБ, ` +
      `heapUsed ${fixed(probe.peakHeapUsedBytes / MIB, 1)} МіБ`,
    '',
    `p95 цього прогону: ${fixed(k6.p95Ms, 1)} мс — з --cpu-prof і probe.ts, тож з накладними ` +
      'витратами профайлера; p95 для SLO й порівнянь — ' +
      `reports/load-${series}-${scenario}.txt (npm run load).`,
  );
  return `${lines.join('\n')}\n`;
}
