/**
 * Тест-захист боттлнеку (spec-fix-01 лаби 5, п. 5, 6; spec-fix-02, п. 4; architecture.md
 * лаби 5, розд. 13): для п'яти операцій суміші Σ рядків від порту `db` пакета
 * `@splittrip/trip-store` за один HTTP-запит однакова для поїздки з 5 і з 500 витратами —
 * залежить лише від учасників і розміру сторінки. Часу не міряє. Лише Postgres (`npm run test:api:db`, `npm test`); на `memory` пропускається.
 * Імпортує лише те, що було до усунення (харнес, `onRows`): на коміті «до» тест падає на
 * assert, а не на імпорті чи типах (spec-fix-01, п. 6).
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import postgres from 'postgres';

import { type Harness, MODE, type Reply, type User, field, startHarness } from './harness.ts';

const skip = MODE !== 'postgres' && 'лише для npm run test:api:db';
const DATABASE_URL = process.env.DATABASE_URL ?? '';

const SMALL = 5;
const LARGE = 500;

interface Fixture {
  readonly id: string;
  readonly a: string;
  readonly b: string;
}

let h: Harness;
let me: User;
let db: postgres.Sql;
/** Σ `rows.length` запитів порту `db` з останнього скидання. */
let rows = 0;
let small: Fixture;
let large: Fixture;

const as = (method: string, url: string, body?: unknown): Promise<Reply> =>
  h.call(method, url, body === undefined ? { token: me.token } : { token: me.token, body });

async function created(method: string, url: string, body: unknown): Promise<string> {
  const res = await as(method, url, body);
  assert.equal(res.status, 201, res.text);
  return field<string>(res, 'id');
}

/**
 * Поїздка з тими самими 3 учасниками й 2 переказами (через HTTP) і `expenses` витратами
 * порівну на всіх — SQL напряму, одним запитом, щоб L не створювати 500 HTTP-запитами.
 */
async function tripWith(expenses: number): Promise<Fixture> {
  const id = await created('POST', '/trips', { name: 'Тест-захист', currency: 'UAH' });
  const a = await created('POST', `/trips/${id}/participants`, { name: 'А' });
  const b = await created('POST', `/trips/${id}/participants`, { name: 'Б' });
  const c = await created('POST', `/trips/${id}/participants`, { name: 'В' });
  await created('POST', `/trips/${id}/transfers`, { fromId: a, toId: b, amount: 100 });
  await created('POST', `/trips/${id}/transfers`, { fromId: b, toId: c, amount: 50 });
  await db`
    with e as (
      insert into expenses (id, trip_id, payer_id, amount, split_mode, description)
      select gen_random_uuid(), ${id}::uuid, ${a}::uuid, 300, 'equal', 'витрата ' || i
        from generate_series(1, ${expenses}::int) as i
      returning id
    )
    insert into expense_shares (trip_id, expense_id, participant_id, amount)
    select ${id}::uuid, e.id, p.id, 100
      from e cross join participants p
     where p.trip_id = ${id}::uuid`;
  return { id, a, b };
}

interface Operation {
  readonly name: string;
  readonly method: 'GET' | 'POST';
  readonly status: number;
  url(trip: Fixture): string;
  body?(trip: Fixture): unknown;
}

/** Сторінка `get_trip`, менша за S: інакше S читала б менше лише через неповну сторінку. */
const PAGE = 3;

const OPERATIONS: readonly Operation[] = [
  // Першою: до `post_expense` кожна витрата обох поїздок має по 3 частки, тож рядків сторінки
  // однаково за будь-якого порядку id (spec-fix-02 лаби 5, п. 4; ADR-0036).
  {
    name: 'get_trip',
    method: 'GET',
    status: 200,
    url: (t) => `/trips/${t.id}?limit=${String(PAGE)}`,
  },
  {
    name: 'post_expense',
    method: 'POST',
    status: 201,
    url: (t) => `/trips/${t.id}/expenses`,
    body: (t) => ({
      payerId: t.a,
      amount: 300,
      split: { mode: 'equal', participantIds: [t.a, t.b] },
    }),
  },
  {
    name: 'post_transfer',
    method: 'POST',
    status: 201,
    url: (t) => `/trips/${t.id}/transfers`,
    body: (t) => ({ fromId: t.a, toId: t.b, amount: 10 }),
  },
  { name: 'get_balances', method: 'GET', status: 200, url: (t) => `/trips/${t.id}/balances` },
  { name: 'get_settlements', method: 'GET', status: 200, url: (t) => `/trips/${t.id}/settlements` },
];

/** Σ рядків порту `db` за один HTTP-запит операції. */
async function rowsOf(op: Operation, trip: Fixture): Promise<number> {
  rows = 0;
  const res = await as(op.method, op.url(trip), op.body?.(trip));
  assert.equal(res.status, op.status, `${op.name}: ${res.text}`);
  return rows;
}

before(async () => {
  if (skip !== false) return;
  h = await startHarness({
    onRows: (count) => {
      rows += count;
    },
  });
  me = await h.user();
  db = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
  small = await tripWith(SMALL);
  large = await tripWith(LARGE);
});
after(async () => {
  if (skip !== false) return;
  await h.close();
  await db.end({ timeout: 5 });
});

describe(
  'тест-захист: рядки db не ростуть із кількістю витрат (spec-fix-01, п. 6; spec-fix-02, п. 4)',
  {
    skip,
  },
  () => {
    for (const op of OPERATIONS) {
      it(`${op.name}: рядків для ${String(LARGE)} витрат стільки ж, як для ${String(SMALL)}`, async () => {
        const s = await rowsOf(op, small);
        const l = await rowsOf(op, large);
        assert.ok(s > 0, `${op.name}: лічильник рядків порту db не спрацював (S = 0)`);
        assert.equal(
          l,
          s,
          `${op.name}: рядків db за запит — S (${String(SMALL)} витрат) ${String(s)}, ` +
            `L (${String(LARGE)} витрат) ${String(l)}`,
        );
      });
    }
  },
);
