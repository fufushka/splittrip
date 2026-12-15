/**
 * Модель агрегату поїздки (architecture.md лаби 1, розд. 4) і порт сховища (ADR-0018,
 * ADR-0035).
 */
import type { Money } from '../money/index.ts';

export type TripStatus = 'open' | 'closed';
export type SplitMode = 'equal' | 'exact';

export interface Participant {
  readonly id: string;
  readonly name: string;
  /** Порядок додавання; визначає розподіл залишкових копійок (ADR-0010). */
  readonly position: number;
}

export interface ExpenseShare {
  readonly participantId: string;
  readonly amount: Money;
}

export interface Expense {
  readonly id: string;
  readonly payerId: string;
  readonly amount: Money;
  readonly splitMode: SplitMode;
  readonly description: string;
  readonly shares: readonly ExpenseShare[];
}

export interface Transfer {
  readonly id: string;
  readonly fromId: string;
  readonly toId: string;
  readonly amount: Money;
}

/** Поїздка без дочірніх сутностей — для списку. */
export interface TripHeader {
  readonly id: string;
  /** `sub` власника з JWT; доступ — лише власнику (ai/lab2/005, п. 2). */
  readonly ownerId: string;
  readonly name: string;
  readonly currency: string;
  readonly status: TripStatus;
  readonly closedAt: Date | null;
  readonly createdAt: Date;
}

/** Шапка й учасники — усе, що потрібно правилам запису витрати чи переказу (ADR-0035). */
export interface TripState extends TripHeader {
  readonly participants: readonly Participant[];
}

/** Учасник із сумами по всіх витратах і переказах поїздки — вхід балансу (ADR-0035). */
export interface ParticipantWithTotals extends Participant {
  /** Σ сум витрат, де учасник — платник. */
  readonly paid: Money;
  /** Σ його часток у витратах. */
  readonly shares: Money;
  /** Σ переказів від нього. */
  readonly transfersFrom: Money;
  /** Σ переказів йому. */
  readonly transfersTo: Money;
}

/** Шапка, учасники й 4 суми на учасника — для балансів і розрахунку (ADR-0035). */
export interface TripTotals extends TripState {
  readonly participants: readonly ParticipantWithTotals[];
}

export interface Trip extends TripState {
  readonly expenses: readonly Expense[];
  readonly transfers: readonly Transfer[];
}

export interface TripPage {
  readonly limit: number;
  /** id останньої поїздки попередньої сторінки; наступна — строго старіші (UUIDv7). */
  readonly cursor?: string;
}

/** Сторінка витрат поїздки в `findPage` (ADR-0036). */
export interface ExpensePage {
  readonly limit: number;
  /** id останньої витрати попередньої сторінки; наступна — строго старіші (UUIDv7). */
  readonly cursor?: string;
}

/**
 * Порт сховища. Реалізації — у `storage` (memory, postgres). Користувача параметром не
 * приймає (spec, крит. 5): `list` бере ініціатора з `context`, решта — за id.
 */
export interface TripRepository {
  create(trip: Trip): Promise<void>;
  findById(id: string): Promise<Trip | null>;
  /**
   * Поїздка зі сторінкою витрат (ADR-0036): шапка, учасники й перекази — повністю, витрат — не
   * більше `page.limit`, новіші першими, старіші за `page.cursor`. Кількість рядків від
   * сховища залежить від `page.limit` і учасників, а не від історії (spec-fix-02 лаби 5,
   * п. 3, 4). `null` — поїздки немає.
   */
  findPage(id: string, page: ExpensePage): Promise<Trip | null>;
  /** Поїздки ініціатора, новіші першими. */
  list(page: TripPage): Promise<TripHeader[]>;
  /**
   * Одна транзакція: блокування поїздки, завантаження агрегату, `mutate`, збереження змін.
   * `mutate` — чиста функція: під час ретраю виконується повторно (ADR-0018). `null` — немає.
   */
  update(id: string, mutate: (trip: Trip | null) => Trip): Promise<Trip>;
  delete(id: string): Promise<void>;
  /**
   * Запис витрати без повного агрегату (ADR-0035). Одна транзакція: `FOR UPDATE` рядка
   * `trips`, завантаження лише шапки й учасників, `decide`, вставка лише нової витрати з
   * частками. `decide` — чиста функція: під час ретраю виконується повторно на свіжому стані
   * (ADR-0018). `null` — поїздки немає. Повертає витрату, яку дала `decide`.
   */
  addExpense(tripId: string, decide: (state: TripState | null) => Expense): Promise<Expense>;
  /** Запис переказу без повного агрегату — як `addExpense`, вставка лише переказу (ADR-0035). */
  addTransfer(tripId: string, decide: (state: TripState | null) => Transfer): Promise<Transfer>;
  /**
   * Шапка, учасники й 4 суми на учасника — у знімку, без блокування (ADR-0035). Кількість
   * рядків від сховища залежить лише від кількості учасників (spec-fix-01 лаби 5, п. 5).
   * `null` — поїздки немає.
   */
  findTotals(tripId: string): Promise<TripTotals | null>;
}
