/**
 * Фоновий виконавець кроків даних та індексів (spec лаби 4, крит. 18–21; architecture.md лаби 4,
 * розд. 7.4–7.5). Працює після старту HTTP у тому самому процесі: окремий клієнт на URL
 * міграцій, одна зарезервована сесія для advisory lock, `SET` і роботи. Помилка кроку не
 * зупиняє сервіс: лише лог, повтор — на наступному старті. Проміс ніколи не відхиляється.
 */
import { setTimeout as sleep } from 'node:timers/promises';

import type postgres from 'postgres';

import { log } from '../context/index.ts';
import type { BackgroundPlan, DataStep, IndexStep } from './migrate.ts';
import { type Session, connect, errorCode } from './postgres/client.ts';

/** Інший ключ, ніж у структури (2_026_024): інакше CIC і xact-lock чекали б одне одного. */
const LOCK_KEY = 2_026_025;
/** Lock зайнятий іншою копією — повтор (009, п. 26). */
const LOCK_RETRY_MS = 30_000;
/** Тайм-аути батчу даних `[AI]` (7.4, п. 4). */
const BATCH_LOCK_TIMEOUT_MS = 3000;
const BATCH_STATEMENT_TIMEOUT_MS = 60_000;
const MAX_BATCHES = 10_000;
/**
 * Розширений протокол замість simple (типовий для `unsafe` без параметрів): файл даних — один
 * оператор-батч (7.1), і файл із кількома Postgres відхилить (42601), а `count` — рядки батчу.
 */
const ONE_STATEMENT = { prepare: false, simple: false } as postgres.UnsafeQueryOptions;

/** Запит postgres.js: `cancel()` шле CancelRequest для активного запиту чи знімає з черги. */
interface Cancellable {
  cancel(): void;
}

/** Сесія фону: кожен запит іде через `run`, щоб `close()` скасував саме поточний (7.5). */
interface Worker {
  readonly session: Session;
  run<Q extends Cancellable>(query: Q): Q;
}

async function inTransaction<T>(w: Worker, body: () => Promise<T>): Promise<T> {
  await w.run(w.session`begin`);
  try {
    const result = await body();
    await w.run(w.session`commit`);
    return result;
  } catch (error) {
    await w.session`rollback`.catch(() => undefined);
    throw error;
  }
}

async function record(w: Worker, step: DataStep): Promise<void> {
  await w.run(
    w.session`insert into schema_migrations (name, sha256) values (${step.name}, ${step.hash})`,
  );
}

/** Батчі до 0 рядків; кожен — транзакція з тайм-аутами; 0 рядків → облік у тій самій. */
async function runData(w: Worker, step: DataStep): Promise<void> {
  log.info({ step: step.name }, 'background: step executing');
  for (let batch = 1; batch <= MAX_BATCHES; batch++) {
    const rows = await inTransaction(w, async () => {
      await w.run(
        w.session`select set_config('lock_timeout', ${String(BATCH_LOCK_TIMEOUT_MS)}, true),
                         set_config('statement_timeout', ${String(BATCH_STATEMENT_TIMEOUT_MS)}, true)`,
      );
      const { count } = await w.run(w.session.unsafe(step.text, [], ONE_STATEMENT));
      if (count === 0) await record(w, step);
      return count;
    });
    log.info({ step: step.name, batch, rows }, 'background: batch');
    if (rows === 0) return;
  }
  throw new Error(`${step.name}: понад ${String(MAX_BATCHES)} батчів`);
}

async function indexValid(w: Worker, index: string): Promise<boolean | undefined> {
  const [row] = await w.run(
    w.session<{ valid: boolean }[]>`
      select indisvalid as valid from pg_index where indexrelid = to_regclass(${index})`,
  );
  return row?.valid;
}

/** Немає → файл; невалідний → drop і файл; валідний → лише облік (7.4, п. 5). */
async function runIndex(w: Worker, step: IndexStep): Promise<void> {
  log.info({ step: step.name }, 'background: step executing');
  const valid = await indexValid(w, step.index);
  if (valid !== true) {
    // Ім'я — з файлу за шаблоном ідентифікатора (migrate.ts), тож вставка в SQL безпечна.
    if (valid === false) {
      await w.run(w.session.unsafe(`drop index concurrently if exists ${step.index}`));
    }
    await w.run(w.session.unsafe(step.text));
    if ((await indexValid(w, step.index)) !== true) {
      throw new Error(`${step.name}: індекс ${step.index} невалідний після створення`);
    }
  }
  await record(w, step);
}

/** Session lock без очікування; зайнятий — повтор кожні 30 с, доки не `close()`. */
async function acquire(w: Worker, signal: AbortSignal): Promise<boolean> {
  for (;;) {
    const [row] = await w.run(
      w.session<{ locked: boolean }[]>`select pg_try_advisory_lock(${LOCK_KEY}) as locked`,
    );
    if (row?.locked === true) return true;
    log.info({}, 'background: lock busy');
    const waited = await sleep(LOCK_RETRY_MS, true, { signal }).catch(() => false);
    if (!waited) return false;
  }
}

/** Кроки, яких ще немає в обліку: план міг виконати інший процес, поки цей чекав lock. */
async function remaining(w: Worker, plan: BackgroundPlan): Promise<BackgroundPlan> {
  const rows = await w.run(w.session<{ name: string }[]>`select name from schema_migrations`);
  const done = new Set(rows.map((row) => row.name));
  return {
    data: plan.data.filter((step) => !done.has(step.name)),
    indexes: plan.indexes.filter((step) => !done.has(step.name)),
  };
}

/**
 * Виконує план фону: дані, потім індекси. `signal` (від `App.close()`) скасовує поточний
 * запит і зупиняє очікування lock; клієнт закривається завжди.
 */
export async function startBackground(
  url: string,
  plan: BackgroundPlan,
  signal: AbortSignal,
): Promise<void> {
  log.info(
    { data: plan.data.length, indexes: plan.indexes.length },
    `background: data ${String(plan.data.length)}, indexes ${String(plan.indexes.length)}`,
  );
  if ((plan.data.length === 0 && plan.indexes.length === 0) || signal.aborted) return;

  const sql = connect({ url, prepare: true, maxConnections: 1, idleTimeout: 0 });
  let current: Cancellable | undefined;
  const cancel = (): void => {
    current?.cancel();
  };
  signal.addEventListener('abort', cancel, { once: true });
  let step: string | undefined;
  try {
    const session = await sql.reserve();
    const w: Worker = {
      session,
      run(query) {
        signal.throwIfAborted();
        current = query;
        return query;
      },
    };
    try {
      await w.run(session`set statement_timeout = 0`);
      if (await acquire(w, signal)) {
        try {
          const todo = await remaining(w, plan);
          for (const data of todo.data) {
            step = data.name;
            await runData(w, data);
          }
          for (const index of todo.indexes) {
            step = index.name;
            await runIndex(w, index);
          }
        } finally {
          await session`select pg_advisory_unlock(${LOCK_KEY})`.catch(() => undefined);
        }
      }
    } finally {
      session.release();
    }
  } catch (error) {
    log.error({ step, code: errorCode(error) }, 'background: step failed');
  } finally {
    signal.removeEventListener('abort', cancel);
    await sql.end({ timeout: 5 });
  }
}
