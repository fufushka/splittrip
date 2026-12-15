# SplitTrip

Сервіс для обліку спільних витрат у подорожі. Користувач створює поїздку й додає
учасників. Для кожної витрати він вказує, хто заплатив, скільки, між ким вона ділиться і
як: порівну або конкретними сумами. SplitTrip рахує баланс кожного учасника й пропонує
перекази, після яких усі розраховуються. Коли баланси обнулено, поїздку закривають.

Правила продукту: [spec-fix-02](docs/specs/lab1-foundation/spec-fix-02.md),
[spec-fix-03](docs/specs/lab1-foundation/spec-fix-03.md). Архітектура:
[architecture.md](docs/specs/lab1-foundation/architecture.md).

## Лаби

| Лаба | Точка входу для рев'ю |
|---|---|
| 1 — фундамент і структура | [DEFENSE.md](docs/specs/lab1-foundation/DEFENSE.md) |
| 2 — HTTP API і база даних | [DEFENSE.md](docs/specs/lab2-api-db/DEFENSE.md) |
| 3 — тестування | [DEFENSE.md](docs/specs/lab3-testing/DEFENSE.md) |
| 4 — CI/CD і стейдж | [DEFENSE.md](docs/specs/lab4-ci-cd/DEFENSE.md) |
| 5 — аудит продуктивності | [DEFENSE.md](docs/specs/lab5-perf-audit/DEFENSE.md) |

## Вимоги

- **Node.js ≥ 24** — <https://nodejs.org>.
- **git** — hook-и й визначення версії.
- **Docker** — для роботи з БД (локальний Supabase, `npm run db:start`), для `npm test` і
  для збірки образу (C16, `docker build`).
- **Для вимірів лаби 5** (`npm run load`, `profile`, `perf:*`) — Docker Desktop: застосунок,
  k6 і Supabase працюють у контейнерах; ~6 ГБ вільного диска для бази `perf` і шаблонів
  `perf_tpl_*`. Для сценарію `staging` — `PERF_STAGE_EMAIL` і `PERF_STAGE_PASSWORD` у
  `.env.perf` (не комітиться, як `.env`).

## Запуск

```sh
git clone https://github.com/fufushka/splittrip.git
cd splittrip
npm ci          # залежності + автоматичне підключення git-hook-ів
npm run check   # усі перевірки: формат, лінт, міграції, чистота, типи, межі, збірка, smoke, тести, покриття
```

`npm run check` на чистому клоні має пройти без інших кроків. Ті самі перевірки CI
запускає на кожному PR у `main`; зелений прогін замінює звіт чистого клону
([DoD](standarts/definition-of-done.md) 0.4).

| Команда | Що робить |
|---|---|
| `npm ci` | Встановлює залежності з lock-файлу й підключає hook-и |
| `npm run check` | Запускає перевірки з [standarts/checks.md](standarts/checks.md) |
| `npm run format` | Форматує код |
| `npm run smoke` | Збирає застосунок і запускає smoke-тест |
| `npm test` | Усі рівні тестів однією командою (C14, потрібен Docker); `-- --report` → `reports/npm-test.txt` лаби 3 |
| `npm run test:unit` | Unit-тести `test/unit/` (`ids`, `money`, `balances`, `idempotency`, Auth на фейку) і покриття `balances` від них |
| `npm run test:api` | API-тести всіх сценаріїв на `STORAGE=memory` (C11) |
| `npm run coverage` | Unit + API на `memory` з покриттям і пороги гілок на файл (C13) |
| `npm run mutation [-- before\|after\|before2\|after2]` | Мутації Stryker (C15); з назвою серії — звіт `reports/mutation-<arg>.txt` лаби 5 |
| `npm run db:start` / `db:stop` | Локальний Supabase у Docker: Postgres `54322`, API `54321` |
| `npm run db:migrate` | Міграції `db/migrations/` на `DATABASE_URL` (типово — локальний Supabase) |
| `npm run lint:migrations` | Лінтер міграцій squawk (C17): структура з `0004`, `db/data`, `db/indexes`; код 1 — порушення, 2 — не вдалося перевірити |
| `npm run test:api:db` | Ті самі API-тести + тести БД на `STORAGE=postgres` в окремій базі `run_<id>` (C12) |
| `npm run report:db` | Звіт поведінки на БД: ретраї, збої, fail-fast, N+1 → `reports/09-db-behaviour.txt` |
| `npm run load -- before\|after\|before2\|after2 [typical\|stress\|staging]` | Навантаження k6 на образі з SHA HEAD (C18); `before2`/`after2` — крок `get_trip`, без `staging`; без сценарію — типовий, потім стрес; код 1 — порушено SLO типового, 2 — не вдалося перевірити → `reports/load-<серія>-<сценарій>.txt`, `staging-<серія>.txt` |
| `npm run profile -- before\|after typical\|stress` | Той самий стенд із `--cpu-prof` і `pg_stat_statements` (C19) → `reports/profile-<серія>-<сценарій>.txt` |
| `npm run perf:seed` | Будує шаблон даних `perf_tpl_<hash>` без вимірів (раз, хвилини); `load`, `profile` і `perf:db` будують його самі, якщо немає |
| `npm run perf:db -- before\|after\|before2\|after2` | `EXPLAIN ANALYZE` кожного SQL операцій суміші на типовій і великій поїздці → `reports/db-<серія>.txt` |
| `npm run perf:compare [-- 2]` | «До → після» і вердикт крит. 13 → `reports/before-after.txt`; з `2` — крок `get_trip` (spec-fix-02): серії `before2`/`after2` → `reports/before-after2.txt`; код 1 — ціль не досягнуто |
| `npm run perf:guard -- <sha-до> [2]` | Тест-захист `test/api/perf-guard.test.ts` червоний на коміті до усунення й зелений на HEAD → `reports/guard.txt`; з `2` — `reports/guard2.txt` |
| `npm run perf:clean` | Видаляє бази `perf`, `perf_tpl_*` і контейнери `st-perf-*` |
| `npm run ai-trace` | Показує коміти для кожного промпту в `ai/` |
| `npm run demo` | Відтворює відмови перевірок, звіти — у `reports/` лаби |
| `npm run dev` | Запускає сервер із сирців у режимі спостереження |
| `npm start` | Запускає зібраний сервер (`PORT`, `HOST`, `APP_VERSION`, `STORAGE`, `LOG_LEVEL`) |

API — [contract.md](docs/specs/lab2-api-db/contract.md): `/auth/*`, `/trips*`, `/health`,
`/ready`, `/version`. `STORAGE=memory` (типово) — усе в пам'яті процесу, включно з фейковим
Auth: дані зникають після перезапуску.

## База даних

```sh
npm run db:start        # Docker: локальний Supabase; ключ підпису JWT створюється сам
npm run db:migrate      # схема в базі postgres локального Supabase
npm run test:api:db     # база run_<id> → міграції → тести → база видаляється
```

Застосунок на БД: `.env` за зразком [.env.example](.env.example) (`STORAGE=postgres`,
`DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`), далі `npm run dev`. Для хмари —
`DATABASE_URL` Supavisor transaction pooler (порт 6543). Передумова хмарного проєкту:
вимкнено «Confirm email» (Authentication → Sign In / Providers → Email) — підтвердження email
поза обсягом ([spec-fix-03](docs/specs/lab2-api-db/spec-fix-03.md)).

## Тести

Рівні — [spec лаби 3](docs/specs/lab3-testing/spec.md), розд. «Рівні тестів»; рішення —
мутації [ADR-0022](docs/adr/0022-stryker-tap-runner.md), покриття
[ADR-0023](docs/adr/0023-builtin-coverage-per-file.md), `npm test`
[ADR-0024](docs/adr/0024-npm-test-orchestrator.md).

| Рівень | Що перевіряє | Тека | Команда |
|---|---|---|---|
| Unit | Модуль без справжніх БД і Supabase; фейк у процесі тесту дозволений | `test/unit/` | `npm run test:unit` |
| API на `memory` (не рівень) | `app.inject`, сховище в пам'яті, фейковий Auth | `test/api/` | `npm run test:api` (C11) |
| Інтеграційні | Ті самі тести на справжніх Postgres (`run_<id>`) і Supabase Auth | `test/api/` | `npm run test:api:db` (C12), `npm test` |
| E2E | Зібраний `dist/main.js` окремим процесом, справжні БД і Auth, `fetch` | `test/e2e/` | лише `npm test` |

```sh
npm test                    # Docker → Supabase → run_<id> → unit → інтеграційні → E2E → пороги
npm test -- --report        # те саме + вивід у docs/specs/lab3-testing/reports/npm-test.txt
npm run coverage            # пороги гілок на unit + API на memory, без Docker
npm run mutation -- before  # Stryker; звіт «до» у reports/ лаби 5 (after — «після»)
```

- `npm test` піднімає Supabase, якщо його не запущено, і не зупиняє після прогону; базу
  `run_<id>` і застосунок прибирає й після падіння етапу. Без Docker — код ≠ 0 до тестів.
- E2E окремо не запускаються: адресу застосунку (`E2E_BASE_URL`) дає `npm test`.
- Покриття — вбудоване в Node; пороги гілок: ≥ 90% на `money`, `trips/domain`,
  `trips/service`, `idempotency` і 100% на `balances`. У check і pre-push — на unit + API на
  `memory`, у `npm test` — на unit + інтеграційних.
- Мутації — `money`, `balances` (`break` 100%), `trips/domain`, `trips/service` проти unit +
  API на `memory`, без Docker. Аналіз вижилих —
  [mutation-analysis.md](docs/specs/lab3-testing/reports/mutation-analysis.md).
- `npm test` і `npm run mutation` — вручну перед здачею, у hook-и не входять (C14, C15).

## Git-hook-и

Hook-и підключаються під час `npm ci` (скрипт `prepare`). Кожен лише викликає `npm run …` ([ADR-0014](docs/adr/0014-npm-scripts-over-makefile.md)).

| Hook | Ціль | Блокує, якщо |
|---|---|---|
| pre-commit | `npm run pre-commit` | формат, лінт (лише доданих файлів), чистота репо або лінтер міграцій (`npm run lint:migrations`, C17) не проходять |
| commit-msg | `npm run commit-msg` | повідомлення не за [standarts/commits.md](standarts/commits.md) |
| pre-push | `npm run pre-push` | типи, межі модулів, збірка, smoke, unit- чи API-тести (C11) або пороги покриття (`npm run coverage`, C13) не проходять |

## CI/CD і стейдж

Стейдж: <https://splittrip-staging.onrender.com> — `/version` (SHA образу), `/ready`,
`/health`. Дизайн — [architecture.md](docs/specs/lab4-ci-cd/architecture.md) лаби 4;
рішення — [ADR-0025](docs/adr/0025-staging-render-ghcr.md) (стейдж),
[ADR-0026](docs/adr/0026-ci-github-actions-jobs.md) (CI),
[ADR-0027](docs/adr/0027-main-ruleset-no-bypass.md) (ruleset),
[ADR-0028](docs/adr/0028-startup-migrations-background-steps.md) (міграції на старті),
[ADR-0029](docs/adr/0029-squawk-migration-linter.md) (squawk).

**CI** — [`.github/workflows/ci.yml`](.github/workflows/ci.yml): на PR у `main`, push у
`main` і `workflow_dispatch` паралельно йдуть сім jobs, кожен — окремий статус у PR
(перевірки — [standarts/checks.md](standarts/checks.md)):

| Job | Перевірки | Що запускає |
|---|---|---|
| `style` | C1, C3 | `npm run format:check`, `npm run hygiene` |
| `lint` | C2 | `npm run lint` |
| `build` | C5–C8 | `npm run typecheck`, `boundaries`, `smoke` |
| `test` | C11, C13, C14 | `npm run test:api`, `coverage`, `npm test` (Supabase у Docker на раннері) |
| `commits` | C4 | `npm run commit-msg` для кожного коміту PR чи push у `main` |
| `image` | C16 | `docker build`; контейнер на `STORAGE=memory`: `/health` 200, `/version` = SHA |
| `migrations` | C17 | `npm run lint:migrations` |

**Захист `main`** — ruleset [`.github/rulesets/main.json`](.github/rulesets/main.json)
([ADR-0027](docs/adr/0027-main-ruleset-no-bypass.md)): лише через PR, усі сім jobs
обов'язкові, гілка актуальна з `main`, без force-push і видалення, обходу немає навіть для
власника, мердж — лише merge-комітом.

**CD** — job `deploy`, не обов'язковий: лише на push у `main` і `workflow_dispatch`, після
зелених семи jobs. Збирає образ, публікує `ghcr.io/fufushka/splittrip:<повний SHA>`,
викликає deploy hook Render з `imgURL` цього тегу й чекає, доки стейдж віддасть
`/version` = SHA і `/ready` 200, — не довше 10 хв від hook. Викотити гілку до мерджу:
`gh workflow run CI --ref <гілка>`. Єдиний секрет у GitHub — `RENDER_DEPLOY_HOOK_URL`;
доступу до БД стейджу й SSH у CI немає (крит. 15 лаби 4).

**Render** налаштовується вручну в Dashboard: Web Service з образу, план Free, Health Check
Path `/ready` — трафік переходить на нову версію лише після `/ready` 200 (blue-green),
інакше лишається на старій. Секрети — лише в env Render:

| Змінна | Що містить | Хто використовує |
|---|---|---|
| `STORAGE` | `postgres` | `compose.ts` |
| `DATABASE_URL` | transaction pooler Supabase, `…:6543/postgres` | пул застосунку ([ADR-0015](docs/adr/0015-postgres-js-driver.md)) |
| `MIGRATION_DATABASE_URL` | session pooler Supabase, `…:5432/postgres` | структура, seed, фонові кроки |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | проєкт Supabase лаби 2 | `auth` |
| `SEED_OWNER_ID` | UUID демо-користувача, лише на стейджі | seed |
| `LOG_LEVEL`, `PORT` | `info`; `PORT` ставить Render | `http`, `main.ts` |
| `HOST`, `APP_VERSION` | у Render не задаються: є в образі, значення з Render перекрило б SHA | `main.ts`, `system` |

Передумова — у проєкті Supabase вимкнено «Confirm email» (розділ «База даних»).
`SEED_OWNER_ID` — `id` демо-користувача, створеного через `POST /auth/signup` на стейджі.

**Міграції на старті контейнера**
([ADR-0028](docs/adr/0028-startup-migrations-background-steps.md),
[standarts/migrations.md](standarts/migrations.md)):

- `db/migrations/` — структура, до HTTP, транзакція на файл з `lock_timeout` 3 с; помилка
  → код ≠ 0, і Render лишає стару версію.
- `db/seed/` — демо-поїздка, лише з `SEED_OWNER_ID`; після структури, до HTTP.
- `db/data/`, `db/indexes/` — у фоні після старту HTTP: батчі даних, потім індекси
  `CONCURRENTLY`.
- squawk (C17) перевіряє структуру з `0004`, `db/data` і `db/indexes`.

Образ локально: `docker build -t splittrip .`, далі
`docker run -p 3000:3000 -e STORAGE=memory -e PORT=3000 splittrip` (`HOST=0.0.0.0` задано
в образі; без `--build-arg APP_VERSION=<SHA>` `/version` віддає `unknown`).

## Продуктивність

Аудит лаби 5 — [spec](docs/specs/lab5-perf-audit/spec.md),
[architecture.md](docs/specs/lab5-perf-audit/architecture.md),
[spec-fix-01](docs/specs/lab5-perf-audit/spec-fix-01.md). Звіти —
[reports/](docs/specs/lab5-perf-audit/reports/): вибір модуля
[selection.md](docs/specs/lab5-perf-audit/reports/selection.md), порівняння
[before-after.txt](docs/specs/lab5-perf-audit/reports/before-after.txt) і висновки
[audit.md](docs/specs/lab5-perf-audit/reports/audit.md) (після серії «після»). Крок 2 —
сторінки витрат у `GET /trips/:id`: [spec-fix-02](docs/specs/lab5-perf-audit/spec-fix-02.md),
[ADR-0036](docs/adr/0036-trip-expenses-pages.md),
[before-after2.txt](docs/specs/lab5-perf-audit/reports/before-after2.txt).

```sh
npm run db:start                  # локальний Supabase: Auth і Postgres стенду
npm run load -- before            # типовий, потім стрес; код 1 — порушено SLO типового
npm run profile -- before stress  # той самий стенд із профайлером, один повтор 60 с
npm run perf:clean                # прибрати бази perf, perf_tpl_* і контейнери st-perf-*
```

- **Стенд** ([ADR-0030](docs/adr/0030-k6-load-testing-in-docker.md)): образ за `Dockerfile`
  з `APP_VERSION` = SHA HEAD (брудне дерево → код 2), контейнер `--cpus=1 --memory=512m`;
  навантаження — k6 у контейнері `grafana/k6:2.4.0`: не npm-пакет, а окремий інструмент;
  прогрів 30 с + 5 повторів × 60 с. Сирі результати — `coverage/perf/`, не в репо.
- **Профіль** ([ADR-0031](docs/adr/0031-builtin-profiler-and-pg-stat-statements.md)):
  вбудований профайлер Node (`--cpu-prof` + preload `scripts/perf/probe.ts`: ELU, затримка
  event loop, RSS, `heapUsed`) і час SQL із `pg_stat_statements`; `.cpuprofile` не
  комітиться.
- **Дані** ([ADR-0032](docs/adr/0032-perf-data-reset-from-template.md)): окрема база `perf`
  (~1 000 власників, ~5 000 поїздок, ~1 млн витрат + 3 поїздки по 2 000) — перед кожним
  сценарієм копія шаблону `perf_tpl_<hash>`; бази `postgres` і `run_<id>` не зачіпаються.
- **Стейдж** — `npm run load -- before|after staging`: лише k6 проти стейджу, 2 VU окремого
  користувача (`PERF_STAGE_*`); поїздки прогону видаляються, результат — у звіті.
- **Крок 2, `get_trip`** ([ADR-0036](docs/adr/0036-trip-expenses-pages.md)):
  `GET /trips/:id?limit=<1–100>&cursor=<id>` віддає витрати сторінками — типово 20, новіші
  першими, `nextCursor` для наступної; учасники й перекази — повністю. Серії `before2` /
  `after2` знімають поспіль на одному стенді: `npm run load -- before2 stress` на коміті до
  усунення, `npm run load -- after2 stress` на HEAD, далі `npm run perf:guard -- <sha-до> 2`
  і `npm run perf:compare -- 2`. Якщо Docker Engine емулює образ `linux/amd64` (Mac на ARM),
  звіт має про це примітку; з серіями `before` / `after` такі цифри не порівнюють.

## Пакет `@splittrip/trip-store`

`packages/trip-store/` — npm workspace `@splittrip/trip-store`
([ADR-0033](docs/adr/0033-npm-workspaces-library-package.md) — workspaces і exports,
[ADR-0034](docs/adr/0034-trip-store-package-and-db-port.md) — межа й DI,
[spec-fix-01](docs/specs/lab5-perf-audit/spec-fix-01.md)): Postgres-реалізація репозиторію
поїздок, винесена з `storage` за вимірами лаби 5.

- **Що в ньому:** `createTripStore({ db, log, currentUser })`, порти `Db` (транзакції й
  запити) і `TripStore`, структурні копії типів (`Trip`, `TripState`, `TripTotals`…).
  Драйвера немає: реалізація `db` на postgres.js (таймаути, ретраї,
  `SourceUnavailableError`) — у `src/modules/storage`, складає все `src/compose.ts`; на
  `STORAGE=memory` пакет не використовується.
- **Збірка:** `npm run build` (C7) — спершу пакет (`packages/trip-store/dist/` з `.d.ts`),
  потім застосунок; `dist/` не в репо.
- **Запуск:** `exports` за замовчуванням ведуть на `src/index.ts` — `npm run dev`, тести й
  Stryker працюють без збірки. Зібраний застосунок — лише з умовою
  `node --conditions=@splittrip/dist dist/main.js` (`npm start`, CMD образу, smoke, E2E),
  інакше `ERR_MODULE_NOT_FOUND`.
- **Межі (C6, `npm run boundaries`):** пакет імпортує лише `src/compose.ts` і лише як
  `@splittrip/trip-store`; сам пакет не імпортує `src/`, зовнішні пакети й `node:*`.
  Порушення відтворює сценарій 10 `npm run demo`.

## Залежності

| Пакет | Навіщо |
|---|---|
| `fastify` | HTTP-сервер зі схемами валідації й логером ([ADR-0003](docs/adr/0003-fastify-http.md)) |
| `jose` | Перевірка й (у фейку) підпис JWT Supabase Auth ([ADR-0017](docs/adr/0017-supabase-auth-http-and-jwks.md)) |
| `postgres` | Драйвер Postgres: SQL tagged templates, пул, транзакції ([ADR-0015](docs/adr/0015-postgres-js-driver.md)) |
| `@splittrip/trip-store` | Власний workspace-пакет `packages/trip-store/`, не з реєстру npm: Postgres-репозиторій поїздок ([ADR-0033](docs/adr/0033-npm-workspaces-library-package.md), [ADR-0034](docs/adr/0034-trip-store-package-and-db-port.md)) |
| `supabase` | CLI локального Supabase у Docker для ізольованого середовища ([ADR-0020](docs/adr/0020-sql-migrations-and-isolated-db.md)) |
| `squawk-cli` | Лінтер міграцій Postgres — перевірка C17, `npm run lint:migrations`: ловить індекс без `CONCURRENTLY`, `DROP`/`RENAME` колонки, `NOT NULL` без default ([ADR-0029](docs/adr/0029-squawk-migration-linter.md)) |
| `typescript` | Статичний аналіз типів і збірка `dist/`; ~6.0 через typescript-eslint ([ADR-0001](docs/adr/0001-typescript-on-node-24.md)) |
| `@types/node` | Типи вбудованих модулів Node 24 |
| `prettier` | Форматер коду й конфігів — перевірка C1 ([ADR-0005](docs/adr/0005-prettier-eslint-tsc.md)) |
| `eslint` | Лінтер — перевірка C2 |
| `@eslint/js` | Базові правила ESLint для JavaScript |
| `typescript-eslint` | Правила лінту з інформацією про типи (забуті `await` тощо) |
| `dependency-cruiser` | Автоматичні межі модулів — перевірка C6 ([ADR-0006](docs/adr/0006-dependency-cruiser-boundaries.md)) |
| `husky` | Підключає git-hook-и під час `npm ci` ([ADR-0007](docs/adr/0007-husky-lint-staged-hooks.md)) |
| `lint-staged` | Перевіряє в pre-commit лише додані до коміту файли |
| `@stryker-mutator/core` | Мутаційне тестування — перевірка C15, `npm run mutation` ([ADR-0022](docs/adr/0022-stryker-tap-runner.md)) |
| `@stryker-mutator/tap-runner` | Запускає тести `node:test` під Stryker через TAP-вивід, з покриттям на тест-файл |
| `@stryker-mutator/typescript-checker` | Відкидає мутанти з помилками типів (`CompileError`), щоб вони не рахувалися вижилими |
| `grafana/k6:2.4.0` | Docker-образ, не npm-пакет: генератор навантаження зі сценаріями, перцентилями й порогами SLO — `npm run load`, C18 ([ADR-0030](docs/adr/0030-k6-load-testing-in-docker.md)) |

## Структура

```
src/main.ts            точка входу процесу
src/compose.ts         composition root: сховище, Auth, сервіси, сервер (ADR-0016)
src/modules/<модуль>/  вхід — index.ts; перелік і межі — architecture.md лаби 2
packages/<name>/       workspace-пакет @splittrip/<name>: src/ → dist/; зараз — trip-store
db/                    SQL на старті: migrations/, seed/; data/, indexes/ — коли з'являться файли
test/smoke/            smoke-тест зібраного застосунку
test/unit/             unit-тести: без справжніх БД і Supabase, фейки в процесі
test/api/              API-тести сценаріїв (memory, з лаби 2 — і postgres)
test/e2e/              E2E зібраного застосунку через fetch; запускає npm test
scripts/               перевірки C3, C4, C9, C13; npm test; база run_<id>; мутації; db-скрипти
scripts/perf/          виміри лаби 5: load, profile, perf:*; сценарії k6 — k6/*.js
Dockerfile             образ застосунку для стейджу й prod (C16)
.github/               CI/CD — workflows/ci.yml; ruleset main — rulesets/main.json
standarts/             інженерні стандарти проєкту
docs/adr/              архітектурні рішення (MADR)
docs/specs/labN-*/     spec, spec-fix, архітектура, аудит, DEFENSE і звіти лаби
ai/labN/               дослівні промпти до ШІ
```
