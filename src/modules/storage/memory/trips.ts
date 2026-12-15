/**
 * `TripRepository` у пам'яті — статичний етап (spec, крит. 1). Агрегати незмінні, тож
 * зберігаються як є. `mutate` і `decide` синхронні, а JS однопотоковий: зміна атомарна без
 * блокувань — той самий контракт, що `FOR UPDATE` дає в Postgres (ADR-0018, ADR-0035).
 */
import { currentUser, log } from '../../context/index.ts';
import { sum } from '../../money/index.ts';
import type {
  Expense,
  Transfer,
  Trip,
  TripHeader,
  TripRepository,
  TripState,
  TripTotals,
} from '../../trips/index.ts';

function header(trip: Trip): TripHeader {
  const { id, ownerId, name, currency, status, closedAt, createdAt } = trip;
  return { id, ownerId, name, currency, status, closedAt, createdAt };
}

/** Ті самі 4 суми на учасника, що SQL сховища, — з агрегату в пам'яті (ADR-0035). */
function totalsOf(trip: Trip): TripTotals {
  return {
    ...header(trip),
    participants: trip.participants.map((p) => ({
      ...p,
      paid: sum(trip.expenses.filter((e) => e.payerId === p.id).map((e) => e.amount)),
      shares: sum(
        trip.expenses
          .flatMap((e) => e.shares)
          .filter((s) => s.participantId === p.id)
          .map((s) => s.amount),
      ),
      transfersFrom: sum(trip.transfers.filter((t) => t.fromId === p.id).map((t) => t.amount)),
      transfersTo: sum(trip.transfers.filter((t) => t.toId === p.id).map((t) => t.amount)),
    })),
  };
}

export function createMemoryTripRepository(): TripRepository {
  const trips = new Map<string, Trip>();

  /** Запис без повного агрегату: `decide` бачить шапку й учасників, `attach` додає результат. */
  function insert<T>(
    id: string,
    op: string,
    decide: (state: TripState | null) => T,
    attach: (trip: Trip, created: T) => Trip,
  ): Promise<T> {
    return new Promise<T>((resolve) => {
      const trip = trips.get(id);
      const created = decide(trip ?? null);
      if (trip === undefined) {
        throw new Error(`Інваріант: decide повернула запис для відсутньої поїздки ${id}`);
      }
      trips.set(id, attach(trip, created));
      log.debug({ tripId: id }, `storage(memory): ${op}`);
      resolve(created);
    });
  }

  return {
    create(trip) {
      trips.set(trip.id, trip);
      log.debug({ tripId: trip.id }, 'storage(memory): create');
      return Promise.resolve();
    },

    findById(id) {
      log.debug({ tripId: id }, 'storage(memory): findById');
      return Promise.resolve(trips.get(id) ?? null);
    },

    findPage(id, { limit, cursor }) {
      log.debug({ tripId: id }, 'storage(memory): findPage');
      const trip = trips.get(id);
      if (trip === undefined) return Promise.resolve(null);
      // Як SQL сховища (ADR-0036): новіші першими, строго старіші за курсор.
      const expenses = trip.expenses
        .filter((e) => cursor === undefined || e.id < cursor)
        .sort((a, b) => (a.id < b.id ? 1 : -1))
        .slice(0, limit);
      return Promise.resolve({ ...trip, expenses });
    },

    list({ limit, cursor }) {
      const owner = currentUser();
      const page = [...trips.values()]
        .filter((t) => t.ownerId === owner && (cursor === undefined || t.id < cursor))
        .sort((a, b) => (a.id < b.id ? 1 : -1))
        .slice(0, limit)
        .map(header);
      log.debug({ count: page.length }, 'storage(memory): list');
      return Promise.resolve(page);
    },

    update(id, mutate) {
      return new Promise<Trip>((resolve) => {
        const next = mutate(trips.get(id) ?? null);
        trips.set(id, next);
        log.debug({ tripId: id }, 'storage(memory): update');
        resolve(next);
      });
    },

    delete(id) {
      trips.delete(id);
      log.debug({ tripId: id }, 'storage(memory): delete');
      return Promise.resolve();
    },

    addExpense(tripId, decide) {
      return insert<Expense>(tripId, 'addExpense', decide, (trip, expense) => ({
        ...trip,
        expenses: [...trip.expenses, expense],
      }));
    },

    addTransfer(tripId, decide) {
      return insert<Transfer>(tripId, 'addTransfer', decide, (trip, transfer) => ({
        ...trip,
        transfers: [...trip.transfers, transfer],
      }));
    },

    findTotals(tripId) {
      log.debug({ tripId }, 'storage(memory): findTotals');
      const trip = trips.get(tripId);
      return Promise.resolve(trip === undefined ? null : totalsOf(trip));
    },
  };
}
