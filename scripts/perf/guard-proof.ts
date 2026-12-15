/**
 * `npm run perf:guard -- <sha-до>` — звіт крит. 11 лаби 5 (spec, крит. 10, 11; spec-fix-01,
 * п. 5, 6; architecture.md, розд. 13) у `reports/guard.txt`: тест-захист
 * `test/api/perf-guard.test.ts` з HEAD на коміті перед усуненням має впасти на assert, на HEAD —
 * пройти.
 *
 * Кроки: `git worktree add --detach` коміту «до» в тимчасову теку ОС (поза репо, тож
 * `node_modules` головної копії не зачіпається) → `npm ci --ignore-scripts` у ній (тесту
 * потрібні лише залежності: `prepare` писав би в спільний git-конфіг, а `supabase` качав би
 * CLI, який тут викликає лише HEAD-копія) → копія тесту з HEAD (`git show`; робоча копія тесту
 * має збігатися з HEAD) → прогін цього одного файлу на Postgres у власній базі `run_<id>`, як
 * `npm run test:api:db` (`run-db.ts`; структура — з `db/migrations` того самого коміту) → той
 * самий файл на HEAD у робочій копії, теж у власній базі. Бази, worktree й теку прибирає
 * `finally`.
 *
 * Результат прогону — за TAP (`--test-reporter=tap`): «зелений» — код 0 і хоч один пройдений
 * тест; «червоний на assert» — кожен провал (крім `subtestsFailed` батьківського `describe`) —
 * `AssertionError`; решта — «не на assert» (імпорт, синтаксис, тип, хук, тайм-аут, жодного
 * виконаного тесту). Код: 0 — «до» червоний на assert, HEAD зелений; 1 — «до» зелений або HEAD
 * не зелений; 2 — не вдалося перевірити («до» впав не на assert, збій інструмента чи прибирання).
 *
 * `npm run perf:guard -- <sha-до> 2` — той самий доказ для кроку усунення `get_trip`
 * (spec-fix-02, п. 4): звіт — `reports/guard2.txt`, `guard.txt` не змінюється.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { openRunDatabase } from '../run-db.ts';

const USAGE = 'Використання: npm run perf:guard -- <sha коміту перед усуненням> [2]';
/** Другий аргумент: крок усунення `get_trip` (spec-fix-02 лаби 5, п. 4). */
const STEP_2 = '2';
const TEST = 'test/api/perf-guard.test.ts';
const REPORTS = 'docs/specs/lab5-perf-audit/reports';
/** Як `npm run test:api:db`, але один файл і TAP — щоб відрізнити `AssertionError`. */
const NODE_TEST = ['--test', '--test-reporter=tap', '--test-timeout=120000', TEST] as const;
/** Рядків діагностики падіння файлу (`# Error …`) у звіті на прогін. */
const DIAGNOSTICS = 3;

/** Збій інструмента — код 2. */
class GuardError extends Error {
  override readonly name = 'GuardError';
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** SIGINT/SIGTERM: дочірній процес зупиняється, далі — лише прибирання (як у `test-all.ts`). */
const interrupt = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    interrupt.abort(new GuardError(`перервано сигналом ${signal}`));
  });
}

// ---------------------------------------------------------------- git і процеси

/** Вивід git як є (`git show` — вміст файлу); помилка — `GuardError` з stderr git. */
function gitRaw(args: readonly string[]): string {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    const stderr = (error as { readonly stderr?: unknown }).stderr;
    const text = typeof stderr === 'string' && stderr.trim() !== '' ? stderr.trim() : reason(error);
    throw new GuardError(`git ${args.join(' ')}: ${text}`, { cause: error });
  }
}

const git = (args: readonly string[]): string => gitRaw(args).trim();

interface Commit {
  readonly sha: string;
  readonly subject: string;
}

function commit(rev: string): Commit {
  let sha: string;
  try {
    sha = git(['rev-parse', '--verify', `${rev}^{commit}`]);
  } catch (error) {
    throw new GuardError(`«${rev}» — не коміт цього репозиторію`, { cause: error });
  }
  return { sha, subject: git(['log', '-1', '--format=%s', sha]) };
}

interface Exit {
  readonly code: number;
  readonly stdout: string;
}

interface ExecOptions {
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
  /** `npm` — через shell, як у `test-all.ts`: уся команда — у `command`, `args` порожні. */
  readonly shell?: boolean;
}

/** Дочірній процес: вивід — у консоль наживо, stdout — ще й у результат (TAP). */
function exec(command: string, args: readonly string[], options: ExecOptions): Promise<Exit> {
  const shown = [command === process.execPath ? 'node' : command, ...args].join(' ');
  console.log(`$ ${shown}${options.cwd === process.cwd() ? '' : `   (у ${options.cwd})`}`);
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      shell: options.shell ?? false,
      stdio: ['ignore', 'pipe', 'pipe'],
      signal: interrupt.signal,
    });
    let stdout = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      process.stdout.write(chunk);
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      process.stderr.write(chunk);
    });
    child.once('error', (error) => {
      const text = interrupt.signal.aborted ? reason(interrupt.signal.reason) : error.message;
      reject(new GuardError(`${shown}: ${text}`, { cause: error }));
    });
    child.once('close', (code) => {
      resolvePromise({ code: code ?? 1, stdout });
    });
  });
}

// ---------------------------------------------------------------- TAP

const COUNTS = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'] as const;
type Count = (typeof COUNTS)[number];

/** `not ok` тесту чи файлу; `subtestsFailed` батьківського `describe` сюди не потрапляє. */
interface Failure {
  readonly test: string;
  /** Шлях від кореня прогону: `test/api/perf-guard.test.ts:57:5`. */
  readonly location: string | undefined;
  readonly failureType: string | undefined;
  /** `name` помилки: `AssertionError`, `TypeError`; немає — падіння файлу чи хука. */
  readonly error: string | undefined;
  /** Перший непорожній рядок `error`. */
  readonly message: string | undefined;
  readonly operator: string | undefined;
  /** `actual` / `expected` як у TAP (рядок — у лапках, число — без). */
  readonly actual: string | undefined;
  readonly expected: string | undefined;
}

interface Tap {
  readonly counts: Readonly<Record<Count, number>>;
  readonly failures: readonly Failure[];
  /** `# …Error…` — вивід падіння файлу (імпорт, синтаксис), до `DIAGNOSTICS` рядків. */
  readonly diagnostics: readonly string[];
}

/** TAP-екранування Node (`\\`, `\#`) і лапки `util.inspect` у значеннях YAML. */
const unescape = (text: string): string =>
  text.replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));

/** Шляхи від кореня прогону: тимчасова тека worktree у звіті — шум. */
function shorten(text: string, root: string): string {
  const posix = root.replaceAll('\\', '/');
  return text
    .replaceAll(`${root}${sep}`, '')
    .replaceAll(`file:///${posix}/`, '')
    .replaceAll(`${posix}/`, '');
}

function relativeLocation(location: string, root: string): string {
  const match = /^(.*):(\d+):(\d+)$/.exec(location);
  if (match?.[1] === undefined) return shorten(location, root);
  const path = relative(root, match[1]);
  const file = path.startsWith('..') || isAbsolute(path) ? match[1] : path.split(sep).join('/');
  return `${file}:${match[2] ?? ''}:${match[3] ?? ''}`;
}

interface YamlValue {
  readonly text: string;
  /** Блок (`|-` чи вкладене відображення) — рядки як є; інакше скаляр (`'…'`, `"…"`, число). */
  readonly block: boolean;
}

/** Ключі блоку `---` … `...` під рядком результату з відступом `indent`. */
function yamlBlock(
  lines: readonly string[],
  start: number,
  indent: string,
): Map<string, YamlValue> {
  const fields = new Map<string, YamlValue>();
  if (lines[start] !== `${indent}  ---`) return fields;
  const key = new RegExp(`^${indent}  ([A-Za-z_]+):(?: (.*))?$`);
  const nested = `${indent}    `;
  let current: string | undefined;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line === `${indent}  ...`) break;
    const match = key.exec(line);
    if (match?.[1] !== undefined) {
      current = match[1];
      const value = match[2] ?? '';
      const block = value === '' || /^[|>][-+]?$/.test(value);
      fields.set(current, { text: block ? '' : value, block });
      continue;
    }
    const field = current === undefined ? undefined : fields.get(current);
    if (current === undefined || field?.block !== true) continue;
    if (!line.startsWith(nested) && line.trim() !== '') continue;
    const text = line.slice(nested.length);
    fields.set(current, { text: field.text === '' ? text : `${field.text}\n${text}`, block: true });
  }
  return fields;
}

/**
 * Скаляр без лапок, блок — з `\n`; `raw` — як у TAP, в один рядок (`actual` / `expected`:
 * рядок лишається в лапках, вкладений об'єкт — через пробіл).
 */
function scalar(value: YamlValue | undefined, raw = false): string | undefined {
  if (value === undefined) return undefined;
  if (value.block && !raw) return value.text;
  if (value.block) {
    const lines = value.text.split('\n').map((l) => l.trim());
    return lines.filter((l) => l !== '').join(' ');
  }
  if (raw) return value.text;
  const quoted = /^(['"])(.*)\1$/.exec(value.text);
  return quoted?.[2] === undefined ? value.text : unescape(quoted[2]);
}

const RESULT = /^(\s*)(ok|not ok) \d+ - (.*)$/;
const COUNT = new RegExp(`^# (${COUNTS.join('|')}) (\\d+)$`);

function parseTap(text: string, root: string): Tap {
  const lines = text.split(/\r?\n/);
  const counts: Record<Count, number> = {
    tests: 0,
    pass: 0,
    fail: 0,
    cancelled: 0,
    skipped: 0,
    todo: 0,
  };
  const failures: Failure[] = [];
  const diagnostics: string[] = [];
  for (const [i, line] of lines.entries()) {
    const count = COUNT.exec(line);
    if (count?.[1] !== undefined) {
      counts[count[1] as Count] = Number(count[2]);
      continue;
    }
    if (/^# \w*Error\b/.test(line) && diagnostics.length < DIAGNOSTICS) {
      diagnostics.push(shorten(unescape(line.slice(2)), root));
      continue;
    }
    const result = RESULT.exec(line);
    if (result?.[2] !== 'not ok') continue;
    const [, indent = '', , title = ''] = result;
    if (/ # TODO\b/i.test(title)) continue;
    const yaml = yamlBlock(lines, i + 1, indent);
    const failureType = scalar(yaml.get('failureType'));
    if (failureType === 'subtestsFailed') continue;
    const message = scalar(yaml.get('error'))
      ?.split('\n')
      .find((l) => l.trim() !== '');
    const location = scalar(yaml.get('location'));
    const test = unescape(title.replace(/ # SKIP\b.*$/i, ''));
    failures.push({
      // Падіння файлу (імпорт, синтаксис) — тест з іменем шляху, на Windows через `\`.
      test: test === TEST.split('/').join(sep) ? TEST : test,
      location: location === undefined ? undefined : relativeLocation(location, root),
      failureType,
      error: scalar(yaml.get('name')),
      message: message === undefined ? undefined : shorten(message.trim(), root),
      operator: scalar(yaml.get('operator')),
      actual: scalar(yaml.get('actual'), true),
      expected: scalar(yaml.get('expected'), true),
    });
  }
  return { counts, failures, diagnostics };
}

// ---------------------------------------------------------------- прогони й вердикт

type Outcome = 'green' | 'assert' | 'other';

const isAssertion = (failure: Failure): boolean =>
  failure.failureType === 'testCodeFailure' && failure.error === 'AssertionError';

function outcome(exitCode: number, tap: Tap): Outcome {
  const { counts, failures } = tap;
  if (exitCode === 0 && failures.length === 0 && counts.fail === 0 && counts.pass > 0) {
    return 'green';
  }
  const asserted = failures.length > 0 && failures.every(isAssertion) && counts.cancelled === 0;
  return exitCode !== 0 && asserted ? 'assert' : 'other';
}

/** 0 — доказ є; 1 — «до» зелений або HEAD не зелений; 2 — «до» впав не на assert. */
function verdict(before: Outcome, head: Outcome): 0 | 1 | 2 {
  if (before === 'other') return 2;
  return before === 'assert' && head === 'green' ? 0 : 1;
}

interface Run {
  /** `«до»` чи `HEAD`. */
  readonly label: string;
  readonly commit: Commit;
  readonly exitCode: number;
  readonly tap: Tap;
  readonly outcome: Outcome;
}

/** Один файл тесту в корені `root` на власній базі `run_<id>`; базу видаляє `finally`. */
async function runTest(label: string, target: Commit, root: string): Promise<Run> {
  const db = openRunDatabase();
  try {
    await db.create();
    console.log(`perf:guard: ${label} — база ${db.name}`);
    await db.migrate(join(root, 'db/migrations'));
    // Ключ підпису не в git: шлях — від головної копії, бо прогін «до» іде в іншій теці.
    const keys = db.env.SUPABASE_SIGNING_KEYS;
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...db.env,
      ...(keys === undefined ? {} : { SUPABASE_SIGNING_KEYS: resolve(keys) }),
    };
    const { code, stdout } = await exec(process.execPath, NODE_TEST, { cwd: root, env });
    interrupt.signal.throwIfAborted();
    const tap = parseTap(stdout, root);
    return { label, commit: target, exitCode: code, tap, outcome: outcome(code, tap) };
  } finally {
    await db.drop();
    console.log(`perf:guard: базу ${db.name} видалено`);
  }
}

// ---------------------------------------------------------------- звіт

const OUTCOMES: Readonly<Record<Outcome, string>> = {
  green: 'зелений',
  assert: 'червоний на assert',
  other: 'впав не на assert',
};

function runLines(run: Run): string[] {
  const { counts, failures, diagnostics } = run.tap;
  const state =
    run.outcome === 'other' && run.exitCode === 0
      ? 'жодного виконаного тесту'
      : OUTCOMES[run.outcome];
  const lines = [
    `${run.label} ${run.commit.sha.slice(0, 7)}: ${state} — node --test: код ` +
      `${String(run.exitCode)}; тестів ${String(counts.tests)}: pass ${String(counts.pass)}, ` +
      `fail ${String(counts.fail)}, cancelled ${String(counts.cancelled)}, ` +
      `skipped ${String(counts.skipped)}`,
  ];
  for (const failure of failures) {
    lines.push(`  not ok — ${failure.test} [${failure.location ?? '—'}]`);
    lines.push(
      isAssertion(failure)
        ? `    AssertionError (${failure.operator ?? '—'}): фактичне ${failure.actual ?? '—'}, ` +
            `очікуване ${failure.expected ?? '—'} — «${failure.message ?? ''}»`
        : `    ${failure.error ?? failure.failureType ?? 'помилка'}: ${failure.message ?? '—'}`,
    );
  }
  if (run.outcome === 'other') lines.push(...diagnostics.map((d) => `  # ${d}`));
  return lines;
}

function verdictLine(code: number, runs: readonly Run[]): string {
  const [before, head] = runs;
  if (code === 0) return '«до» червоний на assert, HEAD зелений — виконано';
  if (before === undefined || head === undefined) return 'не вдалося перевірити';
  if (code === 2) return '«до» впав не на assert — не вдалося перевірити';
  if (before.outcome === 'green') {
    return '«до» зелений: тест не ловить боттлнек на коміті перед усуненням — НЕ ВИКОНАНО';
  }
  return 'HEAD не зелений — НЕ ВИКОНАНО';
}

interface GuardResult {
  readonly arg: string;
  /** `''` — доказ spec-fix-01; `'2'` — крок усунення `get_trip` (spec-fix-02). */
  readonly step: string;
  readonly before: Commit | undefined;
  readonly head: Commit | undefined;
  readonly runs: readonly Run[];
  readonly failure: string | undefined;
  /** Збої прибирання; `undefined` — тимчасової теки ще не було, прибирати нічого. */
  readonly cleanup: readonly string[] | undefined;
  readonly code: number;
}

function cleanupLine(problems: readonly string[] | undefined): string {
  if (problems === undefined) return 'Прибирання: нічого (worktree не створено)';
  if (problems.length === 0) return 'Прибирання: worktree, тимчасову теку й бази run_<id> видалено';
  return `Прибирання: ПОМИЛКА — ${problems.join('; ')}`;
}

function render(result: GuardResult): string {
  const commitLine = (c: Commit | undefined) => (c === undefined ? '—' : `${c.sha} — ${c.subject}`);
  const lines = [
    `# Відтворити: npm run perf:guard -- ${result.before?.sha ?? result.arg}` +
      (result.step === '' ? '' : ` ${result.step}`),
    `# «До» (коміт перед усуненням): ${commitLine(result.before)}`,
    `# HEAD: ${commitLine(result.head)}`,
    `# Тест: ${TEST} з HEAD; у worktree «до» — його копія (git show HEAD:${TEST})`,
    `# Прогін: node ${NODE_TEST.join(' ')} — STORAGE=postgres, власна база run_<id> ` +
      'локального Supabase (scripts/run-db.ts), структура — з db/migrations того самого коміту',
    `# Код виходу: ${String(result.code)}`,
    '',
  ];
  for (const run of result.runs) lines.push(...runLines(run));
  if (result.failure !== undefined) lines.push(`Не вдалося перевірити: ${result.failure}`);
  lines.push(
    '',
    `Вердикт крит. 11: ${verdictLine(result.code, result.runs)}`,
    cleanupLine(result.cleanup),
  );
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------- прибирання й запуск

/**
 * Worktree, тимчасова тека, `git worktree prune`; повертає збої (кожен крок — окремо) чи
 * `undefined`, якщо теки ще не було. Бази `run_<id>` прибирає `runTest`.
 */
function cleanup(parent: string | undefined, worktree: string | undefined): string[] | undefined {
  if (parent === undefined) return undefined;
  const problems: string[] = [];
  const attempt = (what: string, action: () => void): void => {
    try {
      action();
      console.log(`perf:guard: ${what} — OK`);
    } catch (error) {
      problems.push(`${what}: ${reason(error)}`);
      console.error(`perf:guard: ${what} — ПОМИЛКА: ${reason(error)}`);
    }
  };
  if (worktree !== undefined) {
    attempt(`git worktree remove --force ${worktree}`, () => {
      git(['worktree', 'remove', '--force', worktree]);
    });
  }
  attempt(`видалити ${parent}`, () => {
    rmSync(parent, { recursive: true, force: true, maxRetries: 3 });
  });
  attempt('git worktree prune', () => {
    git(['worktree', 'prune']);
  });
  return problems;
}

async function guard(arg: string, step: string): Promise<GuardResult> {
  let before: Commit | undefined;
  let head: Commit | undefined;
  let parent: string | undefined;
  let worktree: string | undefined;
  const runs: Run[] = [];
  let failure: string | undefined;
  let code: number;
  let problems: string[] | undefined;
  try {
    before = commit(arg);
    head = commit('HEAD');
    let source: string;
    try {
      source = gitRaw(['show', `HEAD:${TEST}`]);
    } catch (error) {
      throw new GuardError(`у HEAD немає ${TEST}`, { cause: error });
    }
    if (git(['diff', '--name-only', 'HEAD', '--', TEST]) !== '') {
      throw new GuardError(`робоча копія ${TEST} відрізняється від HEAD — спершу коміт`);
    }

    parent = mkdtempSync(join(tmpdir(), 'splittrip-guard-'));
    // Справжній шлях (без 8.3-імен): з ним node звітує розташування тестів — `shorten`.
    parent = realpathSync.native(parent);
    const root = join(parent, 'worktree');
    git(['worktree', 'add', '--detach', root, before.sha]);
    worktree = root;
    const install = await exec('npm ci --ignore-scripts', [], { cwd: root, shell: true });
    interrupt.signal.throwIfAborted();
    if (install.code !== 0) {
      throw new GuardError(`npm ci у worktree «до»: код виходу ${String(install.code)}`);
    }
    mkdirSync(dirname(join(root, TEST)), { recursive: true });
    writeFileSync(join(root, TEST), source);

    const beforeRun = await runTest('«до»', before, root);
    runs.push(beforeRun);
    const headRun = await runTest('HEAD', head, process.cwd());
    runs.push(headRun);
    code = verdict(beforeRun.outcome, headRun.outcome);
  } catch (error) {
    failure = reason(error);
    code = 2;
  } finally {
    problems = cleanup(parent, worktree);
  }
  if (problems !== undefined && problems.length > 0) code = 2;
  return { arg, step, before, head, runs, failure, cleanup: problems, code };
}

const MEANING = [
  'доказ є: «до» червоний на assert, HEAD зелений',
  'доказу немає: «до» зелений або HEAD не зелений',
  'не вдалося перевірити',
];

const args = process.argv.slice(2);
const [arg, step = ''] = args;
if (
  args.length < 1 ||
  args.length > 2 ||
  arg === undefined ||
  arg.startsWith('-') ||
  (step !== '' && step !== STEP_2)
) {
  console.error(USAGE);
  process.exitCode = 2;
} else {
  const result = await guard(arg, step);
  const text = render(result);
  const report = `${REPORTS}/guard${step}.txt`;
  mkdirSync(REPORTS, { recursive: true });
  writeFileSync(report, text);
  console.log(`\n${text}\nзвіт → ${report}`);
  console.log(
    `npm run perf:guard: код виходу ${String(result.code)} — ${MEANING[result.code] ?? ''}`,
  );
  process.exitCode = result.code;
}
