/**
 * Публічна точка входу модуля `storage` — реалізації портів `TripRepository` (у пам'яті) і
 * `IdempotencyStore` (architecture.md лаби 2, розд. 1) і порт `db` на Postgres: репозиторій
 * поїздок над ним — пакет `@splittrip/trip-store`, його складає `compose.ts` (ADR-0034). Драйвер
 * і транзакції — лише тут, зокрема міграції на старті, seed і фонові кроки (architecture.md
 * лаби 4, розд. 7.6).
 */
import type { IdempotencyStore } from '../idempotency/index.ts';
import { SourceUnavailableError, type TripRepository } from '../trips/index.ts';
import { createMemoryIdempotencyStore } from './memory/idempotency.ts';
import { createMemoryTripRepository } from './memory/trips.ts';
import { type Db, type PostgresConfig, connect, createDb } from './postgres/client.ts';
import { createPostgresIdempotencyStore } from './postgres/idempotency.ts';

export { startBackground } from './background.ts';
export { type BackgroundPlan, MigrationError, migrate, prepareDatabase } from './migrate.ts';
export type { Db, PostgresConfig } from './postgres/client.ts';
export { connect } from './postgres/client.ts';

export interface Storage {
  readonly trips: TripRepository;
  readonly idempotency: IdempotencyStore;
  /** Перевірка готовності джерела для `/ready`; кидає `SourceUnavailableError` з `trips`. */
  ping(): Promise<void>;
  close(): Promise<void>;
}

/** Postgres: без `trips` — репозиторій поїздок над `db` складає `compose.ts` (ADR-0034). */
export interface PostgresStorage extends Omit<Storage, 'trips'> {
  readonly db: Db;
}

export function createMemoryStorage(): Storage {
  return {
    trips: createMemoryTripRepository(),
    idempotency: createMemoryIdempotencyStore(),
    ping: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}

/**
 * Пул і явна перевірка `SELECT now()` на старті: недоступна БД — помилка одразу, а не на
 * першому запиті клієнта (рекомендація лаби; spec «Збої», крит. 9).
 */
export async function createPostgresStorage(config: PostgresConfig): Promise<PostgresStorage> {
  const sql = connect(config);
  const ping = async (): Promise<void> => {
    await sql`select now()`.catch((error: unknown) => {
      throw new SourceUnavailableError('БД не відповідає на select now()', { cause: error });
    });
  };
  await ping().catch(async (error: unknown) => {
    await sql.end({ timeout: 1 });
    throw error;
  });
  return {
    db: createDb(sql),
    idempotency: createPostgresIdempotencyStore(sql),
    ping,
    close: () => sql.end({ timeout: 5 }),
  };
}
