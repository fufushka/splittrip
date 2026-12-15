/**
 * Стенд навантаження лаби 5 (architecture.md, розд. 3, 3.1; ADR-0030), спільний для
 * `npm run load` і `npm run profile`: образ `splittrip:<sha>` за Dockerfile, контейнери
 * `st-perf-net` (netns, forwarder, порт 127.0.0.1:3300), `st-perf-app` і `st-perf-k6`, файли в
 * контейнери й назад (`docker cp`, без bind mount), прибирання. Збій інструмента — `StandError`:
 * оркестратор завершується кодом 2, «не вдалося перевірити» (checks.md).
 */
import { execFileSync, spawn } from 'node:child_process';
import {
  copyFileSync,
  createWriteStream,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { cpus } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { localSupabase } from '../supabase-env.ts';

export const SUPABASE_NETWORK = 'supabase_network_splittrip';
export const SUPABASE_DB = 'supabase_db_splittrip';
export const SUPABASE_KONG = 'supabase_kong_splittrip';
export const NET = 'st-perf-net';
export const APP = 'st-perf-app';
export const K6 = 'st-perf-k6';
/** Платформа образу застосунку — та сама, що на стейджі (Dockerfile; architecture.md, розд. 3.1). */
export const IMAGE_PLATFORM = 'linux/amd64';
/** Образ k6 з точною версією (ADR-0030). */
export const K6_IMAGE = 'grafana/k6:2.4.0';
/** `/ready` і `/version` застосунку з хоста. */
export const HOST_URL = 'http://127.0.0.1:3300';
/** Адреса застосунку для k6 у спільному netns. */
export const STAND_URL = 'http://127.0.0.1:3000';
/** Файли, передані в контейнер, лежать у `/perf/<ім'я файла>`. */
export const PERF_DIR = '/perf';
export const APP_MEMORY = '512m';

const K6_DIR = 'scripts/perf/k6';
const FORWARDER = 'scripts/perf/forward.ts';
const STAGE_DIR = 'coverage/perf/.stage';
/** Що потрапляє в образ: зміни тут без коміту дали б образ не з того SHA (розд. 3.1). */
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
const READY_TIMEOUT_MS = 60_000;
const LOG_TIMEOUT_MS = 15_000;
const POLL_MS = 500;

export class StandError extends Error {
  override readonly name = 'StandError';
}

export const reason = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const interrupt = new AbortController();

/** SIGINT/SIGTERM обривають поточну команду Docker; `finally` оркестратора прибирає стенд. */
export function abortOnSignals(): void {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      interrupt.abort(new StandError(`перервано сигналом ${signal}`));
    });
  }
}

export const interrupted = (): boolean => interrupt.signal.aborted;

interface DockerOptions {
  /** Друкувати команду й вивід наживо. */
  readonly echo?: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly onLine?: (line: string) => void;
  /** `false` — для прибирання: команда виконується й після сигналу. */
  readonly abortable?: boolean;
}

interface DockerResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Ріже потік на рядки для `onLine`; хвіст без `\n` віддає наприкінці. */
function lineSplitter(onLine: ((line: string) => void) | undefined) {
  let rest = '';
  return {
    push(chunk: string): void {
      if (onLine === undefined) return;
      const parts = (rest + chunk).split(/\r?\n/);
      rest = parts.pop() ?? '';
      for (const line of parts) onLine(line);
    },
    end(): void {
      if (onLine !== undefined && rest !== '') onLine(rest);
      rest = '';
    },
  };
}

function docker(args: readonly string[], options: DockerOptions = {}): Promise<DockerResult> {
  const echo = options.echo ?? false;
  if (echo) console.log(`$ docker ${args.join(' ')}`);
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, {
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(options.abortable === false ? {} : { signal: interrupt.signal }),
    });
    let stdout = '';
    let stderr = '';
    const outLines = lineSplitter(options.onLine);
    const errLines = lineSplitter(options.onLine);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      outLines.push(chunk);
      if (echo) process.stdout.write(chunk);
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
      errLines.push(chunk);
      if (echo) process.stderr.write(chunk);
    });
    child.once('error', (error: NodeJS.ErrnoException) => {
      if (interrupt.signal.aborted) reject(interrupt.signal.reason as Error);
      else if (error.code === 'ENOENT') {
        reject(new StandError('Docker CLI не знайдено (docker: ENOENT)', { cause: error }));
      } else reject(error);
    });
    child.once('close', (code) => {
      outLines.end();
      errLines.end();
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

const tail = (text: string): string => {
  const lines = text.trim().split(/\r?\n/).slice(-10).join('\n');
  return lines === '' ? '' : `\n${lines}`;
};

/** Команда Docker, що мусить вдатися; інакше — `StandError` з хвостом stderr. */
async function must(
  args: readonly string[],
  what: string,
  options: DockerOptions = {},
): Promise<string> {
  const result = await docker(args, options);
  if (result.code !== 0) {
    throw new StandError(`${what}: код виходу docker ${String(result.code)}${tail(result.stderr)}`);
  }
  return result.stdout.trim();
}

function git(args: readonly string[]): string {
  try {
    return execFileSync('git', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    throw new StandError(`git ${args.join(' ')}: ${reason(error)}`, { cause: error });
  }
}

export const gitRev = (ref: string): string => git(['rev-parse', ref]);

/** Незакомічені зміни у файлах образу — код 2: `/version` збрехав би про SHA (розд. 3.1). */
export function assertCleanTree(): void {
  const dirty = git(['status', '--porcelain', '--', ...IMAGE_PATHS]);
  if (dirty !== '') {
    throw new StandError(
      `дерево брудне — образ мав би не той SHA (architecture.md, розд. 3.1):\n${dirty}`,
    );
  }
}

/** Кількість CPU контейнера застосунку: `PERF_APP_CPUS`, за замовчуванням 1 (`ai/lab5/011`, п. 40). */
export function appCpus(): string {
  const value = process.env.PERF_APP_CPUS ?? '1';
  if (!/^\d+(\.\d+)?$/.test(value) || Number(value) <= 0) {
    throw new StandError(`PERF_APP_CPUS=${value}: потрібне додатне число`);
  }
  return value;
}

export interface HostFacts {
  /** Версія Docker Engine. */
  readonly docker: string;
  /** Перший рядок `k6 version`. */
  readonly k6: string;
  /** Архітектура Docker Engine (`amd64`, `arm64`): інша, ніж в образу, — застосунок емулюється. */
  readonly arch: string;
  readonly cpu: string;
  readonly cores: number;
}

/** Docker запущено, образ k6 є (`docker run` тягне його за потреби); CPU хоста. */
export async function hostFacts(): Promise<HostFacts> {
  const engine = await docker(['version', '--format', '{{.Server.Version}} {{.Server.Arch}}']);
  if (engine.code !== 0) {
    throw new StandError(`Docker не запущено (docker version: код ${String(engine.code)})`);
  }
  const k6 = await must(['run', '--rm', K6_IMAGE, 'version'], `docker run ${K6_IMAGE}`);
  const host = cpus();
  const [version = '', arch = 'невідомо'] = engine.stdout.trim().split(/\s+/);
  return {
    docker: version,
    arch,
    k6: k6.split(/\r?\n/)[0] ?? k6,
    cpu: host[0]?.model.trim() ?? 'невідомо',
    cores: host.length,
  };
}

/** Мережа й контейнери Supabase CLI, на які спирається стенд (П2, розд. 20). */
async function checkSupabaseNetwork(): Promise<void> {
  const result = await docker([
    'network',
    'inspect',
    SUPABASE_NETWORK,
    '--format',
    '{{range .Containers}}{{.Name}} {{end}}',
  ]);
  if (result.code !== 0) {
    throw new StandError(`немає мережі ${SUPABASE_NETWORK}: спершу npm run db:start`);
  }
  const names = result.stdout.trim().split(/\s+/);
  const missing = [SUPABASE_DB, SUPABASE_KONG].filter((name) => !names.includes(name));
  if (missing.length > 0) {
    throw new StandError(
      `у мережі ${SUPABASE_NETWORK} немає ${missing.join(', ')}: спершу npm run db:start`,
    );
  }
}

/**
 * Примітка для звітів, коли Docker Engine не тієї архітектури, що образ (spec-fix-02 лаби 5,
 * п. 6): застосунок працює під емуляцією, і цифри не порівнюють із серіями іншого стенда.
 * `undefined` — архітектури збігаються.
 */
export function emulationNote(facts: HostFacts): string | undefined {
  if (IMAGE_PLATFORM === `linux/${facts.arch}`) return undefined;
  return `образ ${IMAGE_PLATFORM} під емуляцією на Docker Engine ${facts.arch}`;
}

export interface StandFacts extends HostFacts {
  /** `git rev-parse HEAD` — з нього зібрано образ. */
  readonly sha: string;
  /** `splittrip:<sha>`. */
  readonly image: string;
  readonly imageId: string;
  readonly imageBytes: number;
  /** Publishable-ключ локального Supabase: у лог і звіт не потрапляє. */
  readonly anonKey: string;
}

/**
 * Перед локальним стендом: чисте дерево, Docker, мережа Supabase, ключ, `docker build`
 * за Dockerfile лаби 4 з `APP_VERSION=<sha>` (розд. 3.1).
 */
export async function prepareLocal(): Promise<StandFacts> {
  const sha = gitRev('HEAD');
  assertCleanTree();
  const host = await hostFacts();
  await checkSupabaseNetwork();
  let anonKey: string;
  try {
    anonKey = localSupabase().anonKey;
  } catch (error) {
    throw new StandError(reason(error), { cause: error });
  }
  const image = `splittrip:${sha}`;
  await must(
    ['build', '--platform', IMAGE_PLATFORM, '--build-arg', `APP_VERSION=${sha}`, '-t', image, '.'],
    'збірка образу',
    { echo: true },
  );
  const [imageId = '', bytes = '0'] = (
    await must(['image', 'inspect', image, '--format', '{{.Id}} {{.Size}}'], 'docker image inspect')
  ).split(' ');
  return { ...host, sha, image, imageId, imageBytes: Number(bytes), anonKey };
}

/** CMD образу (`docker image inspect`), напр. `["node", "dist/main.js"]`. */
export async function imageCommand(image: string): Promise<string[]> {
  const json = await must(
    ['image', 'inspect', image, '--format', '{{json .Config.Cmd}}'],
    'CMD образу',
  );
  return JSON.parse(json) as string[];
}

/** Файли хоста → `/perf/<ім'я>` у створеному, ще не запущеному контейнері. */
async function copyIn(container: string, files: readonly string[]): Promise<void> {
  if (files.length === 0) return;
  const stage = `${STAGE_DIR}/${container}`;
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
  for (const file of files) copyFileSync(file, join(stage, basename(file)));
  await must(['cp', `${stage}/.`, `${container}:${PERF_DIR}`], `docker cp у ${container}`);
}

async function logsOf(container: string): Promise<string> {
  const result = await docker(['logs', container], { abortable: false });
  return result.stdout + result.stderr;
}

/** Чекає, доки лог контейнера задовольнить `done`; повертає лог. */
async function waitLog(
  container: string,
  done: (log: string) => boolean,
  what: string,
): Promise<string> {
  const deadline = Date.now() + LOG_TIMEOUT_MS;
  for (;;) {
    const log = await logsOf(container);
    if (done(log)) return log;
    if (Date.now() > deadline) {
      throw new StandError(
        `${container}: у лозі немає «${what}» за ${String(LOG_TIMEOUT_MS / 1000)} с${tail(log)}`,
      );
    }
    await delay(POLL_MS, undefined, { signal: interrupt.signal });
  }
}

async function waitReady(): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const state = await must(['inspect', '--format', '{{.State.Running}}', APP], 'стан застосунку');
    if (state !== 'true') {
      throw new StandError(`застосунок завершився до GET /ready 200${tail(await logsOf(APP))}`);
    }
    const status = await fetch(`${HOST_URL}/ready`, {
      signal: AbortSignal.any([interrupt.signal, AbortSignal.timeout(2000)]),
    }).then(
      async (res) => {
        await res.arrayBuffer();
        return res.status;
      },
      () => undefined, // Ще не слухає порт.
    );
    if (status === 200) return;
    await delay(POLL_MS, undefined, { signal: interrupt.signal });
  }
  throw new StandError(
    `GET ${HOST_URL}/ready не відповів 200 за ${String(READY_TIMEOUT_MS / 1000)} с${tail(await logsOf(APP))}`,
  );
}

/** `GET <base>/version` → значення `version`. */
export async function fetchVersion(base: string): Promise<string> {
  try {
    const res = await fetch(`${base}/version`, {
      signal: AbortSignal.any([interrupt.signal, AbortSignal.timeout(30_000)]),
    });
    const body = (await res.json()) as { version?: unknown };
    if (res.status !== 200 || typeof body.version !== 'string') {
      throw new Error(`статус ${String(res.status)}`);
    }
    return body.version;
  } catch (error) {
    throw new StandError(`GET ${base}/version: ${reason(error)}`, { cause: error });
  }
}

export interface AppOptions {
  /** База локального Supabase, з якою працює застосунок (`PERF_DB`). */
  readonly database: string;
  /** Прапорці node перед аргументами CMD образу (профіль: `--cpu-prof …`). */
  readonly nodeArgs?: readonly string[];
  /** Файли хоста → `/perf/<ім'я>` у контейнері застосунку до старту. */
  readonly files?: readonly string[];
}

/**
 * Прибирає залишки `st-perf-*` і піднімає стенд: forwarder у `st-perf-net`, застосунок з
 * `--cpus=<PERF_APP_CPUS> --memory=512m`; чекає `GET /ready` 200, звіряє `/version` із SHA
 * образу й лог старту (`structure: none pending`, `background: data 0, indexes 0`, розд. 4.2).
 * Повертає `/version`.
 */
export async function startStand(facts: StandFacts, app: AppOptions): Promise<string> {
  await removeStand();
  await must(
    [
      'create',
      '--name',
      NET,
      '--network',
      SUPABASE_NETWORK,
      '--publish',
      '127.0.0.1:3300:3000',
      facts.image,
      'node',
      `${PERF_DIR}/${basename(FORWARDER)}`,
    ],
    'контейнер мережі',
    { echo: true },
  );
  await copyIn(NET, [FORWARDER]);
  await must(['start', NET], 'старт forwarder', { echo: true });
  await waitLog(NET, (log) => log.includes('forward: '), 'forward: …');

  let command: string[] = [];
  if (app.nodeArgs !== undefined && app.nodeArgs.length > 0) {
    const [bin, ...rest] = await imageCommand(facts.image);
    if (bin !== 'node') throw new StandError(`CMD образу ${facts.image} не починається з node`);
    command = [bin, ...app.nodeArgs, ...rest];
  }
  await must(
    [
      'create',
      '--name',
      APP,
      '--network',
      `container:${NET}`,
      '--cpus',
      appCpus(),
      '--memory',
      APP_MEMORY,
      '--env',
      'STORAGE=postgres',
      '--env',
      `DATABASE_URL=postgres://postgres:postgres@${SUPABASE_DB}:5432/${app.database}`,
      '--env',
      'SUPABASE_URL=http://127.0.0.1:54321',
      // Без значення: docker бере його з env цього процесу, тож у аргументах і лозі ключа немає.
      '--env',
      'SUPABASE_ANON_KEY',
      '--env',
      'LOG_LEVEL=info',
      '--env',
      'PORT=3000',
      facts.image,
      ...command,
    ],
    'контейнер застосунку',
    { echo: true, env: { ...process.env, SUPABASE_ANON_KEY: facts.anonKey } },
  );
  await copyIn(APP, app.files ?? []);
  await must(['start', APP], 'старт застосунку', { echo: true });
  await waitReady();
  const version = await fetchVersion(HOST_URL);
  if (version !== facts.sha) {
    throw new StandError(`/version = ${version}, а образ зібрано з ${facts.sha}`);
  }
  const log = await waitLog(
    APP,
    (text) => text.includes('structure: ') && text.includes('background: data '),
    'structure: … / background: data …',
  );
  if (!log.includes('structure: none pending') || !log.includes('background: data 0, indexes 0')) {
    const lines = log.split(/\r?\n/).filter((line) => /structure: |background: data /.test(line));
    throw new StandError(
      `база ${app.database} не готова до виміру (розд. 4.2): очікувалися «structure: none ` +
        `pending» і «background: data 0, indexes 0»\n${lines.join('\n')}`,
    );
  }
  console.log(`стенд готовий: ${HOST_URL} (/version = ${version})`);
  return version;
}

export interface K6Run {
  readonly script: 'typical' | 'stress' | 'staging';
  /** `stand` — у netns `st-perf-net`; `default` — мережа Docker за замовчуванням (стейдж). */
  readonly network: 'stand' | 'default';
  /** Змінні k6 (`BASE_URL`, `REPEATS`, …): значення — в аргументах `docker create`. */
  readonly env: Readonly<Record<string, string>>;
  /** Змінні, значення яких не мають бути в аргументах і лозі (паролі): лише через env docker. */
  readonly secretEnv?: Readonly<Record<string, string>>;
  /** Додаткові файли → `/perf/<ім'я>` (фікстура). Сценарії `scripts/perf/k6/*.js` — завжди. */
  readonly files?: readonly string[];
  /** Тека сирих результатів: `k6.log`, `summary.json`. */
  readonly outDir: string;
  /** Кожен рядок виводу k6 наживо (напр. `PERF_PHASE measure <epoch мс>`). */
  readonly onLine?: (line: string) => void;
}

export interface K6Result {
  /** Код виходу k6: 0, 99 — порушено пороги, інше — збій. */
  readonly code: number;
  /** `summary.json` з `handleSummary`, якщо k6 його записав. */
  readonly summary: string | undefined;
}

/** Один процес k6 у контейнері `st-perf-k6`; вивід — у консоль, `k6.log` і `onLine`. */
export async function runK6(run: K6Run): Promise<K6Result> {
  await docker(['rm', '--force', K6], { abortable: false });
  const secrets = run.secretEnv ?? {};
  await must(
    [
      'create',
      '--name',
      K6,
      ...(run.network === 'stand' ? ['--network', `container:${NET}`] : []),
      ...Object.entries(run.env).flatMap(([name, value]) => ['--env', `${name}=${value}`]),
      ...Object.keys(secrets).flatMap((name) => ['--env', name]),
      K6_IMAGE,
      'run',
      `${PERF_DIR}/${run.script}.js`,
    ],
    'контейнер k6',
    { echo: true, env: { ...process.env, ...secrets } },
  );
  const scripts = readdirSync(K6_DIR)
    .filter((file) => file.endsWith('.js'))
    .map((file) => `${K6_DIR}/${file}`);
  await copyIn(K6, [...scripts, ...(run.files ?? [])]);
  mkdirSync(run.outDir, { recursive: true });
  const log = createWriteStream(join(run.outDir, 'k6.log'));
  try {
    await docker(['start', '--attach', K6], {
      echo: true,
      onLine: (line) => {
        log.write(`${line}\n`);
        run.onLine?.(line);
      },
    });
  } finally {
    await new Promise((resolve) => log.end(resolve));
  }
  const code = Number(await must(['inspect', '--format', '{{.State.ExitCode}}', K6], 'код k6'));
  const summary = join(run.outDir, 'summary.json');
  const copied = await docker(['cp', `${K6}:/tmp/summary.json`, summary]);
  await docker(['rm', '--force', K6], { abortable: false });
  return { code, summary: copied.code === 0 ? summary : undefined };
}

export interface PhaseMark {
  /** `measure` — початок вікна виміру, `end` — кінець сценарію. */
  readonly phase: 'measure' | 'end';
  readonly epochMs: number;
}

/**
 * `PERF_PHASE <measure|end> <epoch мс>` з логу k6 (`k6/lib.js`, `markPhase`) — межі вікна
 * виміру за годинником виконавця k6, тим самим, що й теги `phase` (розд. 6).
 */
export function perfPhase(line: string): PhaseMark | undefined {
  const match = /PERF_PHASE (measure|end) (\d+)/.exec(line);
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  return { phase: match[1] === 'measure' ? 'measure' : 'end', epochMs: Number(match[2]) };
}

/** SIGTERM застосунку (`docker stop`) з очікуванням виходу; повертає код виходу процесу. */
export async function stopApp(timeoutSeconds = 30): Promise<number> {
  await must(['stop', '-t', String(timeoutSeconds), APP], 'зупинка застосунку', {
    echo: true,
  });
  return Number(
    await must(['inspect', '--format', '{{.State.ExitCode}}', APP], 'код виходу застосунку'),
  );
}

/** `docker cp` з контейнера застосунку (працює й після зупинки): файл чи тека → `to`. */
export async function copyFromApp(from: string, to: string): Promise<void> {
  mkdirSync(dirname(to), { recursive: true });
  await must(['cp', `${APP}:${from}`, to], `docker cp ${from} із застосунку`);
}

/** Лог застосунку (stdout, потім stderr) у файл. */
export async function saveAppLog(path: string): Promise<void> {
  const result = await docker(['logs', APP], { abortable: false });
  if (result.code === 0) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, result.stdout + result.stderr);
  }
}

/** `docker rm -f` усіх `st-perf-*` (k6, застосунок, потім netns); повертає імена. */
export async function removeStand(): Promise<string[]> {
  const list = await docker(
    ['ps', '--all', '--filter', 'name=^st-perf-', '--format', '{{.Names}}'],
    { abortable: false },
  );
  if (list.code !== 0) {
    throw new StandError(`docker ps: код ${String(list.code)}${tail(list.stderr)}`);
  }
  const names = list.stdout.split(/\r?\n/).filter((name) => name !== '');
  // Netns `st-perf-net` спільний — його останнім, окремою командою.
  for (const group of [
    names.filter((name) => name !== NET),
    names.filter((name) => name === NET),
  ]) {
    if (group.length === 0) continue;
    const removed = await docker(['rm', '--force', ...group], { abortable: false });
    if (removed.code !== 0) {
      throw new StandError(`не вдалося видалити ${group.join(', ')}${tail(removed.stderr)}`);
    }
  }
  return names;
}
