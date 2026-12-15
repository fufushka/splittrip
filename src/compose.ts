/**
 * Складання застосунку (architecture.md лаби 2, розд. 1): ресурси процесу створюються тут
 * один раз і передаються у фабрики (ADR-0016). Вибір `STORAGE` — лише тут. Окремо від
 * `main.ts`, щоб API-тести складали той самий застосунок (правило: ніхто не імпортує main).
 * На `postgres` до HTTP ще й готує БД: структура, план фону, seed (architecture.md лаби 4,
 * розд. 7.2); фон стартує окремо — `App.startBackground()`.
 */
import { type Db, createTripStore } from '@splittrip/trip-store';

import { type AuthProvider, createMemoryAuth, createSupabaseAuth } from './modules/auth/index.ts';
import { currentUser, log } from './modules/context/index.ts';
import { type Server, buildServer } from './modules/http/index.ts';
import { createIdempotency } from './modules/idempotency/index.ts';
import {
  type BackgroundPlan,
  type Storage,
  createMemoryStorage,
  createPostgresStorage,
  prepareDatabase,
  startBackground,
} from './modules/storage/index.ts';
import { createSystemInfo } from './modules/system/index.ts';
import { type TripRepository, createTripService } from './modules/trips/index.ts';

export interface ComposeOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly logStream?: { write(line: string): void };
  /** Лише для фейкового Auth: час життя access-токена (тест прострочення). */
  readonly accessTokenTtlSeconds?: number;
  /**
   * Кожен SQL-запит — для лічильника N+1 (spec лаби 2, крит. 10); з параметрами — для EXPLAIN у
   * `npm run perf:db` (spec лаби 5, крит. 5).
   */
  readonly onQuery?: (query: string, parameters: readonly unknown[]) => void;
  /**
   * Кількість рядків кожного запиту порту `db` пакета `@splittrip/trip-store` — Σ за HTTP-запит
   * для тесту-захисту (spec-fix-01 лаби 5, п. 6); лише `postgres`.
   */
  readonly onRows?: (count: number) => void;
  /**
   * Каталог міграцій (`migrations/`, `data/`, `indexes/`, `seed/`) відносно cwd; типово `db`.
   * Тести дають фікстури `test/fixtures/db/<сценарій>` (architecture.md лаби 4, розд. 7.2).
   */
  readonly dbDir?: string;
}

export interface App {
  readonly server: Server;
  /**
   * Кроки даних та індексів у фоні (architecture.md лаби 4, розд. 7.4). `main.ts` не чекає
   * проміс, тести — чекають; він не відхиляється: помилка кроку — лише в лог.
   */
  startBackground(): Promise<void>;
  close(): Promise<void>;
}

/** Помилка конфігурації: процес не стартує (spec «Збої»: падати одразу). */
export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (value === undefined || value === '') {
    throw new ConfigError(`Потрібна змінна середовища ${name}`);
  }
  return value;
}

/** Порожнє значення — як відсутнє, так само як у `required`. */
function optional(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name];
  return value === '' ? undefined : value;
}

interface Resources {
  readonly storage: Storage;
  readonly auth: AuthProvider;
  /** URL структури, seed і фону; на `memory` — немає. */
  readonly migrationUrl: string | undefined;
}

/** Обгортка над `db`: кожен запит повідомляє, скільки рядків повернув (spec-fix-01 лаби 5, п. 6). */
function countRows(db: Db, onRows: (count: number) => void): Db {
  return {
    transaction(fn, mode) {
      return db.transaction(
        (query) =>
          fn(async <Row extends object>(text: string, params: readonly unknown[]) => {
            const rows = await query<Row>(text, params);
            onRows(rows.length);
            return rows;
          }),
        mode,
      );
    },
  };
}

async function resources(env: NodeJS.ProcessEnv, options: ComposeOptions): Promise<Resources> {
  const kind = env.STORAGE ?? 'memory';
  if (kind === 'memory') {
    const auth = await createMemoryAuth(
      options.accessTokenTtlSeconds === undefined
        ? {}
        : { accessTokenTtlSeconds: options.accessTokenTtlSeconds },
    );
    return { storage: createMemoryStorage(), auth, migrationUrl: undefined };
  }
  if (kind === 'postgres') {
    const url = required(env, 'DATABASE_URL');
    // Transaction pooler губить session lock і SET, тож міграції — через session pooler чи
    // пряме з'єднання (architecture.md лаби 4, розд. 7.2; 009, п. 24).
    const migrationUrl = optional(env, 'MIGRATION_DATABASE_URL') ?? url;
    if (migrationUrl.includes(':6543/')) {
      throw new ConfigError(
        'URL міграцій веде на transaction pooler (:6543): задайте MIGRATION_DATABASE_URL — ' +
          "session pooler (:5432) чи пряме з'єднання",
      );
    }
    // Supavisor transaction mode (порт 6543) не підтримує prepared statements (ADR-0015).
    const prepare =
      (env.DATABASE_PREPARE ?? (url.includes(':6543/') ? 'false' : 'true')) === 'true';
    const auth = createSupabaseAuth({
      url: required(env, 'SUPABASE_URL'),
      apiKey: required(env, 'SUPABASE_ANON_KEY'),
    });
    const { db, ...storage } = await createPostgresStorage({
      url,
      prepare,
      ...(options.onQuery === undefined ? {} : { onQuery: options.onQuery }),
    });
    // Репозиторій поїздок — пакет над портом `db` (spec-fix-01 лаби 5, п. 2; ADR-0034).
    const trips: TripRepository = createTripStore({
      db: options.onRows === undefined ? db : countRows(db, options.onRows),
      log,
      currentUser,
    });
    return { storage: { ...storage, trips }, auth, migrationUrl };
  }
  throw new ConfigError(`STORAGE=${kind} не підтримується; доступно: memory, postgres`);
}

export async function composeApp(options: ComposeOptions = {}): Promise<App> {
  const env = options.env ?? process.env;
  const { storage, auth, migrationUrl } = await resources(env, options);

  // Логер ставить buildServer: до нього `context.log` нічого не пише (architecture.md лаби 4, 7.2).
  const server = buildServer({
    system: createSystemInfo(env, () => storage.ping()),
    trips: createTripService({ repo: storage.trips }),
    auth,
    idempotency: createIdempotency({ store: storage.idempotency }),
    ...(env.LOG_LEVEL === undefined ? {} : { logLevel: env.LOG_LEVEL }),
    ...(options.logStream === undefined ? {} : { logStream: options.logStream }),
  });

  let plan: BackgroundPlan | undefined;
  if (migrationUrl !== undefined) {
    plan = await prepareDatabase(
      migrationUrl,
      options.dbDir ?? 'db',
      optional(env, 'SEED_OWNER_ID'),
    ).catch(async (error: unknown) => {
      await server.close();
      await storage.close();
      throw error;
    });
  }

  const stop = new AbortController();
  let background: Promise<void> | undefined;
  return {
    server,
    startBackground() {
      if (migrationUrl === undefined || plan === undefined) return Promise.resolve();
      background ??= startBackground(migrationUrl, plan, stop.signal);
      return background;
    },
    async close() {
      // Фон: скасувати поточний запит і закрити його клієнт, потім сервер і пул (7.5).
      stop.abort();
      await background;
      await server.close();
      await storage.close();
    },
  };
}
