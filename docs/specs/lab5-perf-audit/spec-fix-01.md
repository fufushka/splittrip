# spec-fix-01: Лаба 5 — пакет `@splittrip/trip-store`, записи й баланси суміші без агрегату

Статус: чернетка, на рев'ю автора. Питання AI — [`ai/lab5/021a`](../../../ai/lab5/) (п. 47–50),
`022a` (п. 51–53); відповіді автора — `022`, `023`; `[AI]` — пропозиція AI без явної
відповіді автора.

## Що і навіщо

Доповнює [spec.md](spec.md) (крит. 6–13, 17, 18) і [architecture.md](architecture.md)
(розд. 8, 11–13, 15): модуль, контракт пакета, метрика й ціль (крит. 6); звіти — `reports/`.
Правило вибору ([selection.md](reports/selection.md)) дало `storage`: 130,6 мс на запит у
стресі проти 13,3 у типовому, ×9,8 (`profile-before-stress.txt:25`,
`profile-before-typical.txt:25`); 80,163 з 80,217 мс його SQL — порт «репозиторій поїздок»
(`profile-before-stress.txt:41, 45`). Кожна операція вантажить увесь агрегат: 16 805,9 рядків
на запит проти 1 221,8 (там само, `:41`; `profile-before-typical.txt:42`); 70,2% CPU — GC і
розбір рядків, 7,7% — `groupExpenses`, `sameExpense` (`profile-before-stress.txt:7–12`); ELU
0,971 (`:50`); записи чекають `FOR UPDATE`: помилки `post_expense` 1,82%
(`load-before-stress.txt:27`).

## Уточнення

1. **Пакет (до крит. 6–8; 022, п. 47).** У `packages/trip-store/` (`@splittrip/trip-store`)
   переїжджає Postgres-реалізація порту `TripRepository` — нині
   `src/modules/storage/postgres/trips.ts`. У `src/modules/storage` лишаються postgres.js,
   `client.ts` (транзакції, ретраї, `translate`), міграції, фон, ідемпотентність і реалізація
   в пам'яті: на `STORAGE=memory` пакет не складається, тож C11 його не виконує — його
   перевіряють C12, C14 і тест-захист. Реалізацій свого порту `db` у пакеті немає (крит. 8).
2. **Контракт (до крит. 7, 9; 022, п. 47, 48).** `packages/trip-store/src/index.ts` експортує:
   - `Db` — порт виконавця: `transaction(fn, mode?)`, `fn(query)`, `query(text, params)` →
     рядки; `mode` — `read only` чи знімок, як нині в `list` і `findById` `[AI]`. Реалізація —
     у `storage`: таймаути, до 3 спроб (`fn` повторюється), `SourceUnavailableError` (п. 47) і
     `prepare` з конфігу — інакше postgres.js не готує `unsafe`-запит
     (`node_modules/postgres/src/index.js:122`) `[AI]`.
   - `TripStoreDeps` = `{ db, log, currentUser }` (п. 47) і `createTripStore(deps): TripStore`.
   - `TripStore` і типи (`Trip`, `TripHeader`, `TripState`, `TripTotals`, `Participant`,
     `Expense`, `Transfer`, `Money`, `Logger`) — структурні копії з `trips` і `context` (п. 48);
     суми з БД пакет перевіряє сам, як `money()` `[AI]`. Пакет не імпортує `src/`, зовнішні
     пакети й `node:*`; своїх класів помилок немає — помилки `db` і `decide` йдуть як є `[AI]`.
   - `compose.ts`: `const trips: TripRepository = createTripStore({ db, log, currentUser })`;
     на `memory` — `createMemoryTripRepository()`; розбіжність копій ловить C5 (п. 48).
3. **Порт і поділ (до крит. 9; 022, п. 49; 023, п. 51–53).** Без повного агрегату — лише 4
   операції суміші (023, п. 51). `TripRepository` і його копія `TripStore` отримують метод на
   операцію з чистою `decide` (п. 52): `addExpense(tripId, decide)` і `addTransfer(tripId,
   decide)`, де `decide: (state: TripState | null) => Expense | Transfer`, і читання
   `findTotals(tripId): Promise<TripTotals | null>` `[AI — назва]`. `TripState` — шапка й
   учасники; `TripTotals` — ще й 4 суми на учасника з `GROUP BY`: сплачено, частки, перекази
   від і до (п. 53). `create`, `findById`, `list`, `update(id, mutate)`, `delete` — без змін.

| Операція | Замок і що вантажиться | Чиста функція: що вирішує | Пишеться |
|---|---|---|---|
| `post_expense` → `addExpense` | `FOR UPDATE` рядка `trips`; шапка, учасники | `decide`: доступ власника, далі `trips/domain` — I4, I3 (платник, учасники поділу), I1, I6, залишок за `position` (ADR-0010) → `Expense` | `expenses`, `expense_shares` |
| `post_transfer` → `addTransfer` | `FOR UPDATE` рядка `trips`; шапка, учасники | `decide`: доступ власника, далі `trips/domain` — I4, I3, від ≠ кому → `Transfer` | `transfers` |
| `get_balances` → `findTotals` | без замка, знімок; шапка, учасники, 4 суми на учасника | сервіс: доступ власника; `balances`: баланс за формулою spec-fix-02 лаби 1 (023, п. 53) | — |
| `get_settlements` → `findTotals` | без замка, знімок; те саме | те саме, далі `suggestTransfers` як є (ADR-0011) | — |
| решта: `get_trip`, `POST`/`GET /trips`, `DELETE /trips/:id`, учасники, PUT/DELETE витрати, DELETE переказу, `close` | без змін: `update(id, mutate)` чи `findById`, повний агрегат (ADR-0018) | без змін | без змін |

   Формула балансу одна — у `balances`: `close` рахує її на сумах із повного агрегату,
   `GET …/balances` — на сумах SQL `[AI]`. Нові чисті функції домену — поруч із наявними;
   `addExpense`/`addTransfer` над повним агрегатом лишаються обгортками над ними, тож
   юніт-тести лаби 3 не змінюються (022a, п. 51) `[AI]`, див. «Відкрите питання».
4. **Незмінне (до крит. 9, 12; ADR-0018, ADR-0019; contract.md лаби 2).** Доступ власника —
   першим кроком `decide` у тій самій транзакції (для читань — сервіс над `findTotals`), чужа
   й неіснуюча → 404 `trip_not_found`; `decide` чиста (id — від сервісу) і повторювана під
   ретраєм; обидва види запису спершу беруть `FOR UPDATE` того самого рядка `trips`, тож
   паралельні `close` і `POST expenses` узгоджені (лаба 2, крит. 7); ідемпотентність — поза
   пакетом; коди й тіла HTTP лаби 2 ті самі (409 `trip_closed`; 422 `unknown_participant`,
   `duplicate_participant`, `share_too_small`, `shares_sum_mismatch`, `same_participant`;
   частки й баланси — за `position`); лог `storage(postgres): …` — через `deps.log` з тим
   самим `processId` (лаба 2, крит. 5).
5. **Рядки (до крит. 9, 10; 022, п. 49).** Для 4 операцій п. 3 кількість рядків від `db`
   залежить лише від кількості учасників, не витрат чи переказів; решта — як нині.
6. **Метрика (до крит. 10, 11; 022, п. 50).** Σ `rows.length` усіх `query` порту `db` за
   HTTP-запит; тест обгортає реалізацію `db` з `compose.ts` опцією `composeApp`, як `onQuery`
   (architecture.md, розд. 13, рядок 3) `[AI]`. `test/api/perf-guard.test.ts`: поїздки S
   (5 витрат) і L (500), учасники й перекази однакові; `post_expense`, `post_transfer`,
   `get_balances`, `get_settlements` — `rows(L) = rows(S)`. Опція з'являється разом із
   пакетом, до усунення: інакше на коміті «до» тест упав би не на assert (крит. 11) `[AI]`.
7. **Ціль (до крит. 13; 022, п. 50)** — обидві умови: p95 найгіршого повтору стресу «після»
   < 739,8 мс — найкращого «до» (`load-before-stress.txt:19`); рядків SQL на запит у профілі
   стресу, рядок «разом» (16 807,8, `profile-before-stress.txt:45`), — ≤ 8 400 (022:
   «16 806 → ≤ 8 400», 16 806 — рядок порту, `:41`). У «після» CPU пакета — модуль
   `trip-store`, SQL і postgres.js — `storage` (009, п. 30): `storage` «до» порівнюється з
   сумою `storage` і `trip-store` «після» (крит. 12, 16) `[AI]`.
8. **Мутації (до крит. 17).** Змінюються `trips/domain` (нові чисті функції), `trips/service`
   і `balances` (C15): `npm run mutation -- before` на коміті серії «до» (020), `-- after` —
   на «після».
9. **Стандарти (до крит. 18).** C6: `<name>` = `trip-store`, дозволених зовнішніх імпортів
   пакета немає; `@splittrip/trip-store` імпортує лише `src/compose.ts`, жоден
   `src/modules/*` `[AI]`. C13, C15: модулі переліку лишаються в `src/` — `THRESHOLDS`
   (`scripts/check-coverage.ts:14–20`) і `mutate` (`stryker*.config.js`) без змін; `inPlace`
   і `packages/*/src` у `test:cov` (architecture.md, розд. 15) не потрібні; checks.md 0.7 —
   без нової версії.

## Критерії прийняття

- П. 1, 2: `packages/trip-store/package.json` — `"name": "@splittrip/trip-store"`;
  `src/modules/storage/postgres/trips.ts` немає (git); `npm run build` (C7) →
  `packages/trip-store/dist/index.d.ts` з `Db`, `TripStore`, `TripStoreDeps`, `createTripStore`.
- П. 2, 9: `npm run typecheck` (C5), `npm run boundaries` (C6) — код 0; `npm run demo`,
  сценарій 10 — відмова C6 на кожному порушенні.
- П. 3, 4: `npm run test:api` (C11) і `npm test` (C14) — код 0; очікування тестів лаби 2 у
  `test/api/` (статуси, `code`, тіла) і юніт-тести лаби 3 `test/unit/trips-*.test.ts` не
  змінені (`git diff`) `[AI]`.
- П. 5, 6: `perf-guard.test.ts` — у `npm test` (CI job `test`); `reports/guard.txt`
  (`npm run perf:guard`): коміт перед усуненням — `AssertionError`, HEAD — зелений.
- П. 7: `reports/before-after.txt` (`npm run perf:compare`) — обидві умови виконано.
- П. 8: звіти мутацій «до» і «після» — у `reports/` лаби 5.
- Git: прийняття spec-fix-01, ADR-0034 і ADR-0035 — раніше за перший коміт винесення.

## Обмеження

- Ті самі, що в spec.md; `GET /trips/:id` і HTTP-контракт лаби 2 не змінюються.
- Рішення — ADR-0034 (пакет, DI) і ADR-0035 (доповнює ADR-0018, чинний для решти записів);
  ADR-0012, ADR-0013 чинні.

## Відкрите питання (до прийняття)

1. **Старі доменні функції.** Після 051 сервіс більше не викликає `addExpense`/`addTransfer`
   над повним агрегатом, але 4 юніт-тести лаби 3 будують ними фікстури. (а) Лишити їх
   обгортками над новими функціями — тести без змін, як у 022a, ціна — дві функції, які в
   застосунку викликають лише тести (рекомендовано); (б) прибрати й перевести фікстури
   `test/unit/trips-{participant-in-use,remove-expense,remove-participant,remove-transfer}`
   на літерали `Trip`.
