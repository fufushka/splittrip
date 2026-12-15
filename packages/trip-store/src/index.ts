/**
 * Публічна точка входу `@splittrip/trip-store` — Postgres-реалізація порту «репозиторій
 * поїздок» над портом `db` (spec-fix-01 лаби 5, п. 1, 2; ADR-0034): порти, `createTripStore`
 * і типи даних. Пакет не імпортує `src/`, зовнішні пакети й `node:*` (C6).
 */
export type {
  Db,
  Expense,
  ExpensePage,
  ExpenseShare,
  Logger,
  Money,
  Participant,
  ParticipantWithTotals,
  SplitMode,
  Transfer,
  Trip,
  TripHeader,
  TripPage,
  TripState,
  TripStatus,
  TripStore,
  TripStoreDeps,
  TripTotals,
} from './model.ts';
export { createTripStore } from './store.ts';
