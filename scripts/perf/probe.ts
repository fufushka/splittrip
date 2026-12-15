/**
 * Preload профілю: `node --cpu-prof … --import /perf/probe.ts dist/main.js` (architecture.md
 * лаби 5, розд. 6; ADR-0031). Щосекунди дописує рядок JSONL: дельта
 * `eventLoopUtilization`, гістограма `monitorEventLoopDelay` (p50, p99, max; скидається
 * щосекунди), дельта `cpuUsage`, `rss` і `heapUsed`. Файл — `probe.jsonl` у теці
 * `PERF_PROBE_DIR` (типово `/tmp/perf`, як у контейнері). Лише `node:*`; код застосунку не
 * змінюється.
 *
 * Запис синхронний, тож кожна секунда вже у файлі. SIGTERM обробляє застосунок (`main.ts`:
 * `app.close()` → штатний вихід); на `exit` probe дописує останній неповний інтервал і
 * закриває файл. Власного слухача SIGTERM немає: він вимкнув би завершення за SIGTERM до
 * того, як `main.ts` поставить свій. Таймер `unref`, тож вихід процесу не затримує.
 */
import { closeSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

/** Рядок `probe.jsonl` — інтервал `(tMs − dtMs, tMs]`. */
export interface ProbeSample {
  /** Кінець інтервалу, epoch мс (`Date.now()`) — шкала міток `PERF_PHASE` з k6. */
  readonly tMs: number;
  /** Кінець інтервалу на монотонному годиннику, мкс — шкала міток `.cpuprofile`. */
  readonly monoUs: number;
  readonly dtMs: number;
  /** Частка часу інтервалу, коли event loop був зайнятий (0…1). */
  readonly elu: number;
  /**
   * Інтервал між тіками таймера гістограми, мс; затримка = значення − `eldResolutionMs`.
   * `null` — за інтервал жодного тіку.
   */
  readonly eldP50Ms: number | null;
  readonly eldP99Ms: number | null;
  readonly eldMaxMs: number | null;
  readonly eldResolutionMs: number;
  readonly cpuUserUs: number;
  readonly cpuSystemUs: number;
  readonly rssBytes: number;
  readonly heapUsedBytes: number;
}

const INTERVAL_MS = 1000;
/** Типова роздільність `monitorEventLoopDelay`. */
const RESOLUTION_MS = 10;
const NS_PER_MS = 1e6;

const dir = process.env.PERF_PROBE_DIR ?? '/tmp/perf';
mkdirSync(dir, { recursive: true });
const fd = openSync(join(dir, 'probe.jsonl'), 'w');

const histogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS });
histogram.enable();
let elu = performance.eventLoopUtilization();
let cpu = process.cpuUsage();
let mark = performance.now();

function record(): void {
  const now = performance.now();
  const nextElu = performance.eventLoopUtilization();
  const nextCpu = process.cpuUsage();
  const { rss, heapUsed } = process.memoryUsage();
  const ticked = histogram.count > 0;
  const sample: ProbeSample = {
    tMs: Date.now(),
    monoUs: Number(process.hrtime.bigint() / 1000n),
    dtMs: now - mark,
    elu: performance.eventLoopUtilization(nextElu, elu).utilization,
    eldP50Ms: ticked ? histogram.percentile(50) / NS_PER_MS : null,
    eldP99Ms: ticked ? histogram.percentile(99) / NS_PER_MS : null,
    eldMaxMs: ticked ? histogram.max / NS_PER_MS : null,
    eldResolutionMs: RESOLUTION_MS,
    cpuUserUs: nextCpu.user - cpu.user,
    cpuSystemUs: nextCpu.system - cpu.system,
    rssBytes: rss,
    heapUsedBytes: heapUsed,
  };
  histogram.reset();
  elu = nextElu;
  cpu = nextCpu;
  mark = now;
  writeSync(fd, `${JSON.stringify(sample)}\n`);
}

setInterval(record, INTERVAL_MS).unref();

process.once('exit', () => {
  record();
  histogram.disable();
  closeSync(fd);
});
