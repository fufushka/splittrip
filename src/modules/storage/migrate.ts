/**
 * Раннер SQL-міграцій (ADR-0020) і підготовка БД на старті застосунку (architecture.md лаби 4,
 * розд. 7.1–7.2). Структура — `<dir>/migrations/NNNN-*.sql` за номером, кожен файл — у
 * транзакції під advisory-lock із `lock_timeout` і `statement_timeout`. Облік — у
 * `schema_migrations`: структура без префікса, кроки фону — `data/…` і `indexes/…`; ім'я й
 * SHA-256. Застосований файл, що змінився, — помилка, а не мовчазний пропуск.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { log } from '../context/index.ts';
import { type Sql, connect, errorCode } from './postgres/client.ts';
import { seed } from './seed.ts';

const FILE = /^\d{4}-[a-z0-9-]+\.sql$/;
/** Довільна стала для pg_advisory_xact_lock: один раннер на базу одночасно. */
const LOCK_KEY = 2_026_024;
/** Тайм-аути структури `[AI]` (architecture.md лаби 4, розд. 7.2): впасти швидко, а не висіти. */
const LOCK_TIMEOUT_MS = 3000;
const STATEMENT_TIMEOUT_MS = 30_000;
/**
 * Індексний крок — рівно один `CREATE [UNIQUE] INDEX CONCURRENTLY IF NOT EXISTS <ім'я>` (7.1);
 * ім'я потрібне фону, щоб перевірити `pg_index.indisvalid` (7.4, п. 5).
 */
const INDEX =
  /^\s*create\s+(?:unique\s+)?index\s+concurrently\s+if\s+not\s+exists\s+([a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?)\s/im;

export class MigrationError extends Error {
  override readonly name = 'MigrationError';
  /** Файл кроку (`0004-….sql`, `data/0001-….sql`), якщо помилка стосується файлу. */
  readonly file: string | undefined;
  /** SQLSTATE помилки Postgres (`55P03` — `lock_timeout`), якщо вона була. */
  readonly code: string | undefined;

  constructor(
    message: string,
    details: {
      readonly file?: string;
      readonly code?: string | undefined;
      readonly cause?: unknown;
    } = {},
  ) {
    super(message, { cause: details.cause });
    this.file = details.file;
    this.code = details.code;
  }
}

/** Крок фону: ім'я в обліку (`data/0001-….sql`), текст файлу й хеш. */
export interface DataStep {
  readonly name: string;
  readonly text: string;
  readonly hash: string;
}

/** Індексний крок фону: ще й ім'я індексу з файлу. */
export interface IndexStep extends DataStep {
  readonly index: string;
}

/** Незастосовані кроки фону, знайдені до старту HTTP (architecture.md лаби 4, розд. 7.2). */
export interface BackgroundPlan {
  readonly data: readonly DataStep[];
  readonly indexes: readonly IndexStep[];
}

async function sha256(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * `.sql` каталогу за іменем; ім'я не за `FILE` — помилка. `prefix` — префікс кроку фону в
 * обліку (`data/`, `indexes/`): такого каталогу може не бути → `[]`; структура — обов'язкова
 * (architecture.md лаби 4, розд. 7.1).
 */
function sqlFiles(dir: string, prefix = ''): string[] {
  if (prefix !== '' && !existsSync(dir)) return [];
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  for (const name of files) {
    if (!FILE.test(name)) {
      throw new MigrationError(`Назва міграції не за форматом: ${prefix}${name}`, {
        file: `${prefix}${name}`,
      });
    }
  }
  return files;
}

function changed(name: string): MigrationError {
  return new MigrationError(`Застосовану міграцію ${name} змінено — потрібна нова міграція`, {
    file: name,
  });
}

/** Повертає імена щойно застосованих міграцій структури. */
export async function migrate(sql: Sql, dir: string): Promise<string[]> {
  await sql`create table if not exists schema_migrations (
              name text primary key,
              sha256 text not null,
              applied_at timestamptz not null default now())`;
  const applied: string[] = [];
  for (const name of sqlFiles(dir)) {
    const text = readFileSync(join(dir, name), 'utf8');
    const hash = await sha256(text);
    const done = await sql
      .begin(async (tx) => {
        // Lock — до тайм-аутів: друга копія чекає першу, а не падає на lock_timeout.
        await tx`select pg_advisory_xact_lock(${LOCK_KEY})`;
        await tx`select set_config('lock_timeout', ${String(LOCK_TIMEOUT_MS)}, true),
                        set_config('statement_timeout', ${String(STATEMENT_TIMEOUT_MS)}, true)`;
        const [row] = await tx<{ sha256: string }[]>`
          select sha256 from schema_migrations where name = ${name}`;
        if (row !== undefined) {
          if (row.sha256 !== hash) throw changed(name);
          return false;
        }
        await tx.unsafe(text).simple();
        await tx`insert into schema_migrations (name, sha256) values (${name}, ${hash})`;
        return true;
      })
      .catch((error: unknown) => {
        if (error instanceof MigrationError) throw error;
        const code = errorCode(error);
        const reason = error instanceof Error ? error.message : String(error);
        throw new MigrationError(`Міграція ${name}: ${code ?? 'без SQLSTATE'} — ${reason}`, {
          file: name,
          code,
          cause: error,
        });
      });
    if (done) {
      applied.push(name);
      log.info({ migration: name }, 'migration applied');
    }
  }
  return applied;
}

interface Found<T extends DataStep> {
  readonly step: T;
  /** Крок уже є в обліку. */
  readonly done: boolean;
}

/**
 * Кроки фону `<dir>/data` чи `<dir>/indexes` з позначкою обліку. Хеш перевіряється й для вже
 * застосованих: змінений файл — помилка до HTTP (architecture.md лаби 4, розд. 7.1).
 */
async function findSteps(
  sql: Sql,
  dir: string,
  kind: 'data' | 'indexes',
): Promise<Found<DataStep>[]> {
  const prefix = `${kind}/`;
  const files = sqlFiles(join(dir, kind), prefix);
  if (files.length === 0) return [];
  const rows = await sql<{ name: string; sha256: string }[]>`
    select name, sha256 from schema_migrations where starts_with(name, ${prefix})`;
  const recorded = new Map(rows.map((row) => [row.name, row.sha256]));
  const found: Found<DataStep>[] = [];
  for (const file of files) {
    const name = `${prefix}${file}`;
    const text = readFileSync(join(dir, kind, file), 'utf8');
    const hash = await sha256(text);
    const known = recorded.get(name);
    if (known !== undefined && known !== hash) throw changed(name);
    found.push({ step: { name, text, hash }, done: known !== undefined });
  }
  return found;
}

const pending = <T extends DataStep>(found: readonly Found<T>[]): T[] =>
  found.filter((f) => !f.done).map((f) => f.step);

function indexStep(step: DataStep): IndexStep {
  const index = INDEX.exec(step.text)?.[1];
  if (index === undefined) {
    throw new MigrationError(
      `Індексний файл ${step.name} без імені індексу: очікується ` +
        "CREATE [UNIQUE] INDEX CONCURRENTLY IF NOT EXISTS <ім'я>",
      { file: step.name },
    );
  }
  return { ...step, index };
}

async function planBackground(sql: Sql, dir: string): Promise<BackgroundPlan> {
  const data = pending(await findSteps(sql, dir, 'data'));
  // Ім'я індексу перевіряється в кожному файлі, а не лише в незастосованих.
  const indexes = pending(
    (await findSteps(sql, dir, 'indexes')).map((f) => ({ ...f, step: indexStep(f.step) })),
  );
  return { data, indexes };
}

/**
 * Усе, що має статися до HTTP (architecture.md лаби 4, розд. 7.2): структура → хеші й план фону
 * → seed, на одному з'єднанні (`max: 1`) за URL міграцій. Помилка — відмова старту.
 */
export async function prepareDatabase(
  url: string,
  dir: string,
  seedOwnerId: string | undefined,
): Promise<BackgroundPlan> {
  const sql = connect({ url, prepare: true, maxConnections: 1 });
  try {
    const applied = await migrate(sql, join(dir, 'migrations'));
    log.info(
      { applied },
      applied.length === 0
        ? 'structure: none pending'
        : `structure: applied ${String(applied.length)}`,
    );
    const plan = await planBackground(sql, dir);
    await seed(sql, join(dir, 'seed'), seedOwnerId);
    return plan;
  } finally {
    await sql.end({ timeout: 5 });
  }
}
