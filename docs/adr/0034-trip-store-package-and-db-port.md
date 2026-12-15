---
status: запропоновано
date: 2026-12-15
decision-makers: Dima Pustolyakov
---

# 0034. Пакет `@splittrip/trip-store`: Postgres-репозиторій поїздок, DI через порт `db`

## Контекст і проблема

Правило вибору (spec лаби 5, крит. 6; `reports/selection.md`) за цифрами «до» дало модуль
`storage`: 130,6 мс на запит у стресі, ×9,8 від типового, і 80,163 з 80,217 мс його SQL —
порт «репозиторій поїздок», тобто `src/modules/storage/postgres/trips.ts`
(`reports/profile-before-stress.txt:25, 41, 45`; `profile-before-typical.txt:25`). Його
треба винести в пакет npm workspaces (ADR-0033) з типізованим DI (крит. 7–9) і вирішити:
що саме йде в пакет; як пакет отримує БД, якщо драйвер йому імпортувати не можна (C6,
крит. 8); звідки пакет бере типи `Trip` і `TripRepository`, що живуть у `src/modules/trips`.

## Чинники рішення

- Межа пакета — там, де боттлнек, без зайвого перенесення (`ai/lab5/004`).
- Пакет не імпортує `src/`, драйвери й адаптери своїх портів (C6; architecture.md лаби 5,
  розд. 12).
- DI без контейнера й декораторів; пропущену залежність ловить `tsc` (`ai/lab5/003`, п. 10;
  ADR-0016).
- Базовий модуль `trips` не залежить від реалізації сховища (ADR-0013, ADR-0016).
- Транзакції, таймаути, ретраї й переклад помилок БД — там, де драйвер (ADR-0015, ADR-0018).

## Розглянуті варіанти

Межа пакета (`ai/lab5/021a`, п. 47):

- Репозиторій поїздок → `@splittrip/trip-store`, БД — через порт `db`
- Увесь `storage` → `@splittrip/storage`

Контракт даних (`021a`, п. 48):

- Структурні копії типів у пакеті
- Модель — в окремому пакеті `@splittrip/trip-model`

DI (`ai/lab5/002a`, п. 10):

- Ручні фабрики й порти: `createTripStore(deps)`
- awilix
- tsyringe / InversifyJS

## Рішення

Обрано **репозиторій поїздок → `@splittrip/trip-store`** (`ai/lab5/022`, п. 47),
**структурні копії типів** (`022`, п. 48) і **ручні фабрики** (`ai/lab5/003`, п. 10):

- `packages/trip-store/src/index.ts` експортує лише `Db`, `TripStore`, `TripStoreDeps`,
  `createTripStore(deps)` і типи даних (spec-fix-01 лаби 5, п. 2).
- `TripStoreDeps = { db, log, currentUser }`. `db` — порт виконавця запитів і транзакцій:
  `transaction(fn, mode?)`, `fn(query)`, `query(text, params)` → рядки. Його реалізація на
  postgres.js — у `src/modules/storage`: таймаути, ретраї, переклад помилок у
  `SourceUnavailableError`, `prepare` з конфігу. `log` і `currentUser` — `context.log` і
  `context.currentUser`, передані явно (ADR-0016).
- Пакет оголошує власні копії `Trip`, `TripHeader`, `TripState`, `TripTotals`,
  `Participant`, `Expense`, `Transfer`, `Money`, `Logger` і порту `TripStore`; форму порту
  (метод на операцію суміші поруч з `update(id, mutate)`) визначає ADR-0035
  (`ai/lab5/023`, п. 52). `compose.ts` на `postgres`:
  `const trips: TripRepository = createTripStore({ db, log, currentUser })` — `tsc`
  перевіряє, що копії сумісні з `trips`; на `memory` — `createMemoryTripRepository()` з
  `storage`, як нині.
- `@splittrip/trip-store` імпортує лише `src/compose.ts`; зовнішніх залежностей у пакета
  немає (C6: `package-users` без дозволених модулів, `package-allowlist` порожній).

### Наслідки

- Добре: у пакеті рівно код боттлнеку; драйвер, ретраї й переклад помилок лишаються в
  `storage`, правило C6 `postgres-only-in-storage` не змінюється.
- Добре: `trips` не знає про пакет, пакет — про `src/`; розбіжність контрактів — помилка
  `npm run typecheck`, а не рантайму.
- Добре: тест-захист рахує рядки обгорткою над `db` (spec-fix-01, п. 6) — без
  `pg_stat_statements` і окремої бази.
- Погано: ~50 рядків копій типів (`021a`, п. 48) і власна перевірка сум із БД, як `money()`;
  зміна моделі — у двох місцях.
- Погано: SQL — текст із `$N` без хелперів postgres.js (пакетний `insert`, фрагменти) — їх
  збирає пакет. `unsafe`-запит postgres.js без явного `prepare` не готується
  (`node_modules/postgres/src/index.js:122`): реалізація `db` мусить передати `prepare` з
  конфігу, інакше «після» міряє ще й зміну протоколу. Чи йдуть `unsafe`-запити в
  debug-хук `onQuery` (N+1 лаби 2, `perf:db`) — U, перевіряє перший сеанс реалізації.
- Погано: на `memory` пакет не виконується — C11 і покриття C13 його не бачать; пакет
  перевіряють C12, C14 і тест-захист.
- Погано: профіль «після» ділить колишній `storage` на `storage` (SQL, postgres.js) і
  `trip-store` (CPU пакета) — порівняння «до → після» їх сумує (spec-fix-01, п. 7).

### Підтвердження

- `npm run typecheck` (C5): присвоєння `createTripStore(…)` типу `TripRepository` у
  `compose.ts`.
- `npm run boundaries` (C6): `package-no-app`, `package-allowlist`, `app-via-package-name`,
  `package-users`; `npm run demo`, сценарій 10 — відмова на кожному порушенні.
- `npm run build` (C7) → `packages/trip-store/dist/index.d.ts`; `npm test` (C14) — код 0.

## Плюси й мінуси варіантів

### Репозиторій поїздок → `@splittrip/trip-store`

- Добре: точно місце боттлнеку (80,163 з 80,217 мс SQL `storage`); чистий DI з ресурсом БД
  (architecture.md лаби 5, розд. 11).
- Погано: потрібні порт `db` і його реалізація-адаптер у `src/`.

### Увесь `storage` → `@splittrip/storage`

- Добре: одна межа «увесь SQL — у пакеті».
- Погано: ~1 000 рядків переносу; пакету потрібен драйвер `postgres`, а це забороняє
  `package-allowlist`; `run-db.ts`, `db-migrate.ts`, `perf/seed.ts`, `perf/db-report.ts`
  переходять на пакет; довше й ризикованіше (`021a`, п. 47).

### Структурні копії типів

- Добре: базовий модуль не залежить від реалізації; один пакет.
- Погано: дубль типів.

### Пакет `@splittrip/trip-model`

- Добре: без дубля.
- Погано: два пакети, перенесена модель `trips`, більше змін C6, C13, C15 і часу.

### Ручні фабрики й порти

- Добре: як ADR-0016; зв'язки перевіряє `tsc`; без залежностей.
- Погано: `compose.ts` складає залежності вручну.

### awilix

- Добре: автоматичне зв'язування, scoped-залежності.
- Погано: +1 залежність; реєстрація за іменами, помилка зв'язування — лише в рантаймі.

### tsyringe / InversifyJS

- Добре: декларативні залежності.
- Погано: декоратори й `reflect-metadata` не проходять type stripping Node 24
  (`erasableSyntaxOnly`) — dev і тести довелося б перевести на збірку `tsc`.

## Додаткова інформація

Промпти: `ai/lab5/002a` (п. 9, 10), `003` (п. 9, 10), `021a` (п. 47, 48), `022` (п. 47,
48), `023` (п. 52). spec-fix-01 лаби 5, п. 1, 2, 9; architecture.md лаби 5, розд. 10–12.
Пов'язані:
ADR-0006, ADR-0015, ADR-0016, ADR-0033, ADR-0035.
