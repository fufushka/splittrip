/**
 * `TripStore` на Postgres (contract.md лаби 2, розд. 2; ADR-0018, ADR-0034). Агрегат — 4 запити
 * за `trip_id` незалежно від розміру (без N+1); зміна — одна транзакція з `FOR UPDATE`,
 * збереження різниці пакетними запитами на таблицю, не рядок за рядком. Запис витрати чи
 * переказу й баланси — без повного агрегату: шапка, учасники й 4 суми на учасника (ADR-0035).
 * Читання поїздки — зі сторінкою витрат: рядків — за `limit` і учасниками (ADR-0036).
 * SQL — текст із `$N`, той самий, що збирав тегований шаблон postgres.js; транзакції,
 * таймаути, ретраї й помилки БД — реалізація порту `db` у застосунку.
 */
import type {
  Expense,
  ExpensePage,
  Money,
  Participant,
  Query,
  SplitMode,
  Transfer,
  Trip,
  TripHeader,
  TripState,
  TripStatus,
  TripStore,
  TripStoreDeps,
  TripTotals,
} from './model.ts';

interface TripRow {
  id: string;
  owner_id: string;
  name: string;
  currency: string;
  status: TripStatus;
  closed_at: Date | null;
  created_at: Date;
}

interface ExpenseShareRow {
  id: string;
  payer_id: string;
  amount: string;
  split_mode: SplitMode;
  description: string;
  participant_id: string;
  share_amount: string;
}

interface TransferRow {
  id: string;
  from_id: string;
  to_id: string;
  amount: string;
}

/** Суми — `numeric` (`sum(bigint)`), тож рядком; `0` — учасник без записів. */
interface ParticipantTotalsRow {
  id: string;
  name: string;
  position: number;
  paid: string;
  shares: string;
  transfers_from: string;
  transfers_to: string;
}

// Тексти — з пробілами й переносами, як їх збирав тегований шаблон (`$N` замість `${…}`).
const SELECT_TRIP = 'select * from trips where id = $1';
const SELECT_TRIP_FOR_UPDATE = 'select * from trips where id = $1 for update';
const SELECT_PARTICIPANTS = `
      select id, name, position from participants where trip_id = $1 order by position`;
const SELECT_EXPENSE_SHARES = `
      select e.id, e.payer_id, e.amount, e.split_mode, e.description,
             s.participant_id, s.amount as share_amount
        from expenses e
        join expense_shares s on s.expense_id = e.id
        join participants p on p.trip_id = s.trip_id and p.id = s.participant_id
       where e.trip_id = $1
       order by e.id, p.position`;
/**
 * Сторінка витрат із частками (ADR-0036): підзапит бере не більше `limit` витрат поїздки,
 * новіші першими, далі — частки лише цих витрат; рядків у застосунок — не більше `limit` ×
 * учасників. `page` — порожньо чи `and id < $2`; `limit` — номер останнього параметра.
 * Учасники — за `trip_id` поїздки, а не часток: без проходу всієї таблиці `participants`.
 */
const selectExpensePage = (page: string, limit: string): string => `
      select e.id, e.payer_id, e.amount, e.split_mode, e.description,
             s.participant_id, s.amount as share_amount
        from (select id, payer_id, amount, split_mode, description
                from expenses
               where trip_id = $1 ${page}
               order by id desc
               limit ${limit}) e
        join expense_shares s on s.expense_id = e.id
        join participants p on p.trip_id = $1 and p.id = s.participant_id
       order by e.id desc, p.position`;
const SELECT_TRANSFERS = `
      select id, from_id, to_id, amount from transfers where trip_id = $1 order by id`;
/**
 * 4 суми на учасника (ADR-0035): кожна таблиця — один прохід за `trip_id` з `GROUP BY`,
 * рядків у застосунок — стільки, скільки учасників.
 */
const SELECT_PARTICIPANT_TOTALS = `
      select p.id, p.name, p.position,
             coalesce(e.paid, 0) as paid,
             coalesce(s.shares, 0) as shares,
             coalesce(f.amount, 0) as transfers_from,
             coalesce(t.amount, 0) as transfers_to
        from participants p
        left join (select payer_id, sum(amount) as paid
                     from expenses where trip_id = $1 group by payer_id) e
               on e.payer_id = p.id
        left join (select participant_id, sum(amount) as shares
                     from expense_shares where trip_id = $1 group by participant_id) s
               on s.participant_id = p.id
        left join (select from_id, sum(amount) as amount
                     from transfers where trip_id = $1 group by from_id) f
               on f.from_id = p.id
        left join (select to_id, sum(amount) as amount
                     from transfers where trip_id = $1 group by to_id) t
               on t.to_id = p.id
       where p.trip_id = $1
       order by p.position`;
const UPDATE_TRIP = `update trips set name = $1, status = $2,
                     closed_at = $3 where id = $4`;
const UPDATE_EXPENSE = `update expenses set payer_id = $1, amount = $2,
                     split_mode = $3, description = $4
              where id = $5`;
const INSERT_TRIP = `
          insert into trips (id, owner_id, name, currency, status, closed_at, created_at)
          values ($1, $2, $3, $4,
                  $5, $6, $7)
          on conflict (id) do nothing
          returning 1`;
const SELECT_OWNER = `
          select owner_id from trips where id = $1`;
const DELETE_TRIP = 'delete from trips where id = $1';
/** `page` — порожньо чи `and id < $2`; `limit` — номер останнього параметра. */
const listTrips = (page: string, limit: string): string => `
          select id, owner_id, name, currency, status, closed_at, created_at
            from trips
           where owner_id = $1 ${page}
           order by id desc
           limit ${limit}`;

/** Сума з БД — цілі копійки, як `money()` застосунку (ADR-0009); інакше — помилка. */
function money(value: number): Money {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Гроші — цілі копійки, отримано ${String(value)}`);
  }
  return value as Money;
}

/** `<prefix>($1,$2,…)` — список для `in`, як хелпер `sql(ids)` postgres.js. */
function whereIn(prefix: string, ids: readonly string[]): [string, readonly string[]] {
  return [`${prefix}(${ids.map((_, i) => `$${String(i + 1)}`).join(',')})`, ids];
}

/** `<prefix>("a","b")values($1,$2),($3,$4)` — пакетна вставка, як `sql(rows, 'a', 'b')`. */
function insertRows<Row extends object>(
  prefix: string,
  rows: readonly Row[],
  columns: readonly (keyof Row & string)[],
): [string, readonly unknown[]] {
  const params: unknown[] = [];
  const values = rows.map(
    (row) =>
      `(${columns
        .map((column) => {
          params.push(row[column]);
          return `$${String(params.length)}`;
        })
        .join(',')})`,
  );
  const names = columns.map((column) => `"${column}"`).join(',');
  return [`${prefix}(${names})values${values.join(',')}`, params];
}

function header(row: TripRow): TripHeader {
  return {
    id: row.id,
    ownerId: row.owner_id,
    name: row.name,
    currency: row.currency,
    status: row.status,
    closedAt: row.closed_at,
    createdAt: row.created_at,
  };
}

/** Рядки «витрата × частка» (рядки однієї витрати — поспіль) → витрати з частками. */
function groupExpenses(rows: readonly ExpenseShareRow[]): Expense[] {
  const expenses: Expense[] = [];
  for (const row of rows) {
    let last = expenses.at(-1);
    if (last?.id !== row.id) {
      last = {
        id: row.id,
        payerId: row.payer_id,
        amount: money(Number(row.amount)),
        splitMode: row.split_mode,
        description: row.description,
        shares: [],
      };
      expenses.push(last);
    }
    (last.shares as Expense['shares'][number][]).push({
      participantId: row.participant_id,
      amount: money(Number(row.share_amount)),
    });
  }
  return expenses;
}

/** Витрати з частками: увесь агрегат або сторінка (ADR-0036). */
function expenseShares(
  query: Query,
  id: string,
  page: ExpensePage | undefined,
): Promise<readonly ExpenseShareRow[]> {
  if (page === undefined) return query<ExpenseShareRow>(SELECT_EXPENSE_SHARES, [id]);
  return page.cursor === undefined
    ? query<ExpenseShareRow>(selectExpensePage('', '$2'), [id, page.limit])
    : query<ExpenseShareRow>(selectExpensePage('and id < $2', '$3'), [id, page.cursor, page.limit]);
}

/** 4 запити за `trip_id`; без `page` — увесь агрегат, з `page` — сторінка витрат. */
async function load(
  query: Query,
  id: string,
  lock: boolean,
  page?: ExpensePage,
): Promise<Trip | null> {
  const [row] = lock
    ? await query<TripRow>(SELECT_TRIP_FOR_UPDATE, [id])
    : await query<TripRow>(SELECT_TRIP, [id]);
  if (row === undefined) return null;
  const [participants, expenseRows, transferRows] = await Promise.all([
    query<Participant>(SELECT_PARTICIPANTS, [id]),
    expenseShares(query, id, page),
    query<TransferRow>(SELECT_TRANSFERS, [id]),
  ]);
  return {
    ...header(row),
    participants: participants.map((p) => ({ id: p.id, name: p.name, position: p.position })),
    expenses: groupExpenses(expenseRows),
    transfers: transferRows.map((t): Transfer => ({
      id: t.id,
      fromId: t.from_id,
      toId: t.to_id,
      amount: money(Number(t.amount)),
    })),
  };
}

/** Шапка під `FOR UPDATE` і учасники — стан для `decide` без витрат і переказів (ADR-0035). */
async function loadState(query: Query, id: string): Promise<TripState | null> {
  const [row] = await query<TripRow>(SELECT_TRIP_FOR_UPDATE, [id]);
  if (row === undefined) return null;
  const participants = await query<Participant>(SELECT_PARTICIPANTS, [id]);
  return {
    ...header(row),
    participants: participants.map((p) => ({ id: p.id, name: p.name, position: p.position })),
  };
}

/** Шапка, учасники й 4 суми на учасника — 2 запити незалежно від розміру (ADR-0035). */
async function loadTotals(query: Query, id: string): Promise<TripTotals | null> {
  const [row] = await query<TripRow>(SELECT_TRIP, [id]);
  if (row === undefined) return null;
  const participants = await query<ParticipantTotalsRow>(SELECT_PARTICIPANT_TOTALS, [id]);
  return {
    ...header(row),
    participants: participants.map((p) => ({
      id: p.id,
      name: p.name,
      position: p.position,
      paid: money(Number(p.paid)),
      shares: money(Number(p.shares)),
      transfersFrom: money(Number(p.transfers_from)),
      transfersTo: money(Number(p.transfers_to)),
    })),
  };
}

/** Нові витрати без часток — один пакетний `insert`. */
async function insertExpenses(
  query: Query,
  tripId: string,
  expenses: readonly Expense[],
): Promise<void> {
  if (expenses.length === 0) return;
  const rows = expenses.map((e) => ({
    id: e.id,
    trip_id: tripId,
    payer_id: e.payerId,
    amount: e.amount,
    split_mode: e.splitMode,
    description: e.description,
  }));
  await query(
    ...insertRows('insert into expenses ', rows, [
      'id',
      'trip_id',
      'payer_id',
      'amount',
      'split_mode',
      'description',
    ]),
  );
}

/** Частки витрат — один пакетний `insert`. */
async function insertShares(
  query: Query,
  tripId: string,
  expenses: readonly Expense[],
): Promise<void> {
  const shares = expenses.flatMap((e) =>
    e.shares.map((s) => ({
      trip_id: tripId,
      expense_id: e.id,
      participant_id: s.participantId,
      amount: s.amount,
    })),
  );
  if (shares.length === 0) return;
  await query(
    ...insertRows('insert into expense_shares ', shares, [
      'trip_id',
      'expense_id',
      'participant_id',
      'amount',
    ]),
  );
}

/** Нові перекази — один пакетний `insert`. */
async function insertTransfers(
  query: Query,
  tripId: string,
  transfers: readonly Transfer[],
): Promise<void> {
  if (transfers.length === 0) return;
  const rows = transfers.map((t) => ({
    id: t.id,
    trip_id: tripId,
    from_id: t.fromId,
    to_id: t.toId,
    amount: t.amount,
  }));
  await query(
    ...insertRows('insert into transfers ', rows, ['id', 'trip_id', 'from_id', 'to_id', 'amount']),
  );
}

function byId<T extends { readonly id: string }>(items: readonly T[]): Map<string, T> {
  return new Map(items.map((item) => [item.id, item]));
}

const sameExpense = (a: Expense, b: Expense): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Різниця «до → після» за id; порядок запитів поважає FK. */
async function saveChanges(query: Query, before: Trip, after: Trip): Promise<void> {
  const tripId = after.id;
  const added = <T extends { readonly id: string }>(prev: readonly T[], next: readonly T[]) => {
    const old = byId(prev);
    return next.filter((item) => !old.has(item.id));
  };
  const removed = <T extends { readonly id: string }>(prev: readonly T[], next: readonly T[]) =>
    added(next, prev).map((item) => item.id);

  const oldExpenses = byId(before.expenses);
  const changedExpenses = after.expenses.filter((e) => {
    const old = oldExpenses.get(e.id);
    return old !== undefined && !sameExpense(old, e);
  });
  const newExpenses = added(before.expenses, after.expenses);

  const deletedTransfers = removed(before.transfers, after.transfers);
  if (deletedTransfers.length > 0) {
    await query(...whereIn('delete from transfers where id in ', deletedTransfers));
  }
  const deletedExpenses = removed(before.expenses, after.expenses);
  if (deletedExpenses.length > 0) {
    await query(...whereIn('delete from expenses where id in ', deletedExpenses));
  }
  if (changedExpenses.length > 0) {
    await query(
      ...whereIn(
        'delete from expense_shares where expense_id in ',
        changedExpenses.map((e) => e.id),
      ),
    );
  }
  const deletedParticipants = removed(before.participants, after.participants);
  if (deletedParticipants.length > 0) {
    await query(...whereIn('delete from participants where id in ', deletedParticipants));
  }
  if (
    before.name !== after.name ||
    before.status !== after.status ||
    before.closedAt?.getTime() !== after.closedAt?.getTime()
  ) {
    await query(UPDATE_TRIP, [after.name, after.status, after.closedAt, tripId]);
  }
  const newParticipants = added(before.participants, after.participants);
  if (newParticipants.length > 0) {
    const rows = newParticipants.map((p) => ({ ...p, trip_id: tripId }));
    await query(
      ...insertRows('insert into participants ', rows, ['id', 'trip_id', 'name', 'position']),
    );
  }
  // Заміна витрати (PUT) — по одному UPDATE на витрату; за сценарієм вона одна.
  for (const e of changedExpenses) {
    await query(UPDATE_EXPENSE, [e.payerId, e.amount, e.splitMode, e.description, e.id]);
  }
  await insertExpenses(query, tripId, newExpenses);
  await insertShares(query, tripId, [...changedExpenses, ...newExpenses]);
  await insertTransfers(query, tripId, added(before.transfers, after.transfers));
}

export function createTripStore({ db, log, currentUser }: TripStoreDeps): TripStore {
  /**
   * Запис без повного агрегату (ADR-0035): `FOR UPDATE` рядка `trips`, учасники, `decide`,
   * вставка лише результату. `decide` під ретраєм виконується знову на свіжому стані.
   */
  async function add<T>(
    tripId: string,
    op: string,
    decide: (state: TripState | null) => T,
    insert: (query: Query, created: T) => Promise<void>,
  ): Promise<T> {
    const created = await db.transaction(async (query) => {
      const state = await loadState(query, tripId);
      const result = decide(state);
      if (state === null)
        throw new Error(`Інваріант: decide повернула запис для відсутньої поїздки ${tripId}`);
      await insert(query, result);
      return result;
    });
    log.debug({ tripId }, `storage(postgres): ${op}`);
    return created;
  }

  return {
    async create(trip) {
      await db.transaction(async (query) => {
        // Повтор після обриву на COMMIT (результат невідомий) не дає 23505: та сама поїздка
        // вже є — успіх; чужа з тим самим id — неможлива за UUIDv7 (spec-fix-04, п. 4).
        const inserted = await query(INSERT_TRIP, [
          trip.id,
          trip.ownerId,
          trip.name,
          trip.currency,
          trip.status,
          trip.closedAt,
          trip.createdAt,
        ]);
        if (inserted.length > 0) return;
        const [existing] = await query<{ owner_id: string }>(SELECT_OWNER, [trip.id]);
        if (existing?.owner_id !== trip.ownerId) {
          throw new Error(`Інваріант: id поїздки ${trip.id} уже зайнятий іншим власником`);
        }
      });
      log.debug({ tripId: trip.id }, 'storage(postgres): create');
    },

    findById(id) {
      log.debug({ tripId: id }, 'storage(postgres): findById');
      // Знімок: 4 запити агрегату бачать один і той самий стан.
      return db.transaction(
        (query) => load(query, id, false),
        'isolation level repeatable read read only',
      );
    },

    findPage(id, page) {
      log.debug({ tripId: id }, 'storage(postgres): findPage');
      // Знімок, як у `findById`: шапка, учасники, перекази й сторінка — один і той самий стан.
      return db.transaction(
        (query) => load(query, id, false, page),
        'isolation level repeatable read read only',
      );
    },

    async list({ limit, cursor }) {
      const owner = currentUser();
      const rows = await db.transaction(
        (query) =>
          cursor === undefined
            ? query<TripRow>(listTrips('', '$2'), [owner, limit])
            : query<TripRow>(listTrips('and id < $2', '$3'), [owner, cursor, limit]),
        'read only',
      );
      log.debug({ count: rows.length }, 'storage(postgres): list');
      return rows.map(header);
    },

    async update(id, mutate) {
      const next = await db.transaction(async (query) => {
        const before = await load(query, id, true);
        const after = mutate(before);
        if (before === null)
          throw new Error(`Інваріант: mutate повернула поїздку для відсутнього ${id}`);
        await saveChanges(query, before, after);
        return after;
      });
      log.debug({ tripId: id }, 'storage(postgres): update');
      return next;
    },

    async delete(id) {
      await db.transaction(async (query) => {
        await query(DELETE_TRIP, [id]);
      });
      log.debug({ tripId: id }, 'storage(postgres): delete');
    },

    addExpense(tripId, decide) {
      return add(tripId, 'addExpense', decide, async (query, expense) => {
        await insertExpenses(query, tripId, [expense]);
        await insertShares(query, tripId, [expense]);
      });
    },

    addTransfer(tripId, decide) {
      return add(tripId, 'addTransfer', decide, (query, transfer) =>
        insertTransfers(query, tripId, [transfer]),
      );
    },

    findTotals(tripId) {
      log.debug({ tripId }, 'storage(postgres): findTotals');
      // Знімок: шапка й суми бачать один і той самий стан, як агрегат у `findById`.
      return db.transaction(
        (query) => loadTotals(query, tripId),
        'isolation level repeatable read read only',
      );
    },
  };
}
