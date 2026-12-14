/**
 * C17 — лінтер міграцій squawk (standarts/checks.md, standarts/migrations.md, ADR-0029;
 * architecture лаби 4, розд. 8). Структура з `0004` перевіряється як у транзакції,
 * `db/data` і `db/indexes` — як поза нею; 0001–0003 і seed не перевіряються.
 * Код виходу: 0 — порушень немає, 1 — є порушення, 2 — не вдалося перевірити.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';

const NAME = 'C17 lint:migrations';
/**
 * Точка входу `squawk-cli` з node_modules (поле `bin` пакета) — Node-лаунчер, що запускає
 * бінарник під платформу. Через `node` без shell: однаково на Windows і Linux.
 */
const SQUAWK = 'node_modules/squawk-cli/js/bin/squawk';
const MIGRATIONS = 'db/migrations';
/** 0001–0003 застосовано до лаби 4, вони не змінюються (ADR-0020) і не перевіряються. */
const FIRST_CHECKED = 4;

function squawk(args: readonly string[], stdio: 'inherit' | 'pipe') {
  return spawnSync(process.execPath, [SQUAWK, ...args], { encoding: 'utf8', stdio });
}

function cannotCheck(reason: string): never {
  console.error(`${NAME}: не вдалося перевірити — ${reason}`);
  process.exit(2);
}

/** Імена `.sql` каталогу за порядком; каталогу немає — порожньо. */
function sqlNames(dir: string): string[] {
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => name.endsWith('.sql'))
        .sort()
    : [];
}

/** Пропускається лише файл із номером 0001–0003; решта йде в squawk. */
function isChecked(name: string): boolean {
  const number = /^(\d{4})-/.exec(name)?.[1];
  return number === undefined || Number(number) >= FIRST_CHECKED;
}

const version = squawk(['--version'], 'pipe');
if (version.error !== undefined || version.status !== 0) {
  const detail =
    version.error?.message ?? (version.stderr.trim() || `код ${String(version.status)}`);
  cannotCheck(`squawk --version: ${detail}`);
}
console.log(`${NAME}: ${version.stdout.trim()}`);

if (!existsSync(MIGRATIONS)) cannotCheck(`немає каталогу ${MIGRATIONS}`);

const groups = [
  {
    label: `структура (${MIGRATIONS} з 0004)`,
    flag: '--assume-in-transaction',
    files: sqlNames(MIGRATIONS)
      .filter(isChecked)
      .map((name) => `${MIGRATIONS}/${name}`),
  },
  {
    label: 'дані й індекси (db/data, db/indexes)',
    flag: '--no-assume-in-transaction',
    files: ['db/data', 'db/indexes'].flatMap((dir) =>
      sqlNames(dir).map((name) => `${dir}/${name}`),
    ),
  },
];

let failed = false;
for (const { label, flag, files } of groups) {
  if (files.length === 0) {
    console.log(`${NAME}: ${label} — немає файлів`);
    continue;
  }
  console.log(`${NAME}: ${label} — ${files.join(', ')}`);
  // Явний список файлів без shell і глобів.
  const result = squawk([flag, ...files], 'inherit');
  if (result.error !== undefined || result.status === null) {
    cannotCheck(`squawk ${flag}: ${result.error?.message ?? `сигнал ${String(result.signal)}`}`);
  }
  if (result.status !== 0) failed = true;
}

if (failed) {
  console.error(`${NAME}: squawk знайшов порушення (standarts/migrations.md)`);
  process.exit(1);
}
console.log(`${NAME}: порушень немає`);
