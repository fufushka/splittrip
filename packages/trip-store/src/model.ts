/**
 * Контракт пакета: структурні копії моделі `trips` і `Logger` з `context` застосунку, порт
 * `TripStore` і залежності (spec-fix-01 лаби 5, п. 2; ADR-0034). Пакет не імпортує `src/` —
 * розбіжність копій ловить `tsc` на присвоєнні `TripRepository` у `compose.ts` (C5).
 */

/** Сума в мінімальних одиницях валюти — цілі копійки (ADR-0009). Баланси бувають від'ємні. */
export type Money = number & { readonly __brand: 'Money' };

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

export interface Trip extends TripHeader {
  readonly participants: readonly Participant[];
  readonly expenses: readonly Expense[];
  readonly transfers: readonly Transfer[];
}

export interface TripPage {
  readonly limit: number;
  /** id останньої поїздки попередньої сторінки; наступна — строго старіші (UUIDv7). */
  readonly cursor?: string;
}

/**
 * Порт сховища поїздок — копія `TripRepository` з `trips` (ADR-0018). Користувача параметром не
 * приймає: `list` бере ініціатора з `deps.currentUser`, решта — за id.
 */
export interface TripStore {
  create(trip: Trip): Promise<void>;
  findById(id: string): Promise<Trip | null>;
  /** Поїздки ініціатора, новіші першими. */
  list(page: TripPage): Promise<TripHeader[]>;
  /**
   * Одна транзакція: блокування поїздки, завантаження агрегату, `mutate`, збереження змін.
   * `mutate` — чиста функція: під час ретраю виконується повторно (ADR-0018). `null` — немає.
   */
  update(id: string, mutate: (trip: Trip | null) => Trip): Promise<Trip>;
  delete(id: string): Promise<void>;
}

/** Структурний логер (сумісний з pino): поля першим аргументом, повідомлення — другим. */
export interface Logger {
  debug(fields: object, message?: string): void;
  info(fields: object, message?: string): void;
  warn(fields: object, message?: string): void;
  error(fields: object, message?: string): void;
}

/** Запит у транзакції: текст із `$1…` і параметри → рядки; форму `Row` БД не перевіряє. */
export type Query = <Row extends object>(
  text: string,
  params: readonly unknown[],
) => Promise<readonly Row[]>;

/** Режим транзакції: лише читання чи знімок лише для читання (`list`, `findById`). */
export type TransactionMode = 'read only' | 'isolation level repeatable read read only';

/**
 * Порт виконавця запитів і транзакцій. Реалізація — у застосунку (`storage`): таймаути, до 3
 * спроб із повтором `fn`, переклад помилок БД; пакет передає її помилки як є (ADR-0034).
 */
export interface Db {
  transaction<T>(fn: (query: Query) => Promise<T>, mode?: TransactionMode): Promise<T>;
}

/** Залежності `createTripStore` — усе, що має ефект, передає `compose.ts` (ADR-0016). */
export interface TripStoreDeps {
  readonly db: Db;
  /** Логер запиту (`context.log`): `processId` і `userId` додає сам. */
  readonly log: Logger;
  /** Ініціатор поточного запиту (`context.currentUser`). */
  readonly currentUser: () => string;
}
