# Архітектура SplitTrip — лаба 4 (CI/CD)

Статус: чернетка (фаза 2), не прийнято · Вхід: [spec.md](spec.md) (прийнято, `c634a69`);
рішення автора — `ai/lab4/003–005, 007, 009` (питання — `002a–004a, 006a, 008a`; намір —
`006`). Зовнішні факти — дослідження 2026-12-04: **V** — є в документації (посилання
внизу), **I** — висновок, **U** — не перевірено; I і U перевіряє перший прогін (розд. 13).

Розвиває [лабу 2](../lab2-api-db/architecture.md) і
[лабу 3](../lab3-testing/architecture.md). HTTP API (`/health`, `/ready`, `/version` уже
є), модулі й межі C6 (7.6) не змінюються, тож `contract.md` не потрібен. `[AI]` — вибір
агента, якого немає ні в spec, ні у відповідях автора.

## 1. Конвеєр (крит. 1, 8, 11)

PR у `main` → 7 паралельних CI-jobs → ruleset пускає мердж лише зеленого й актуального
PR і лише merge-комітом → ті самі 7 jobs на merge-коміті → `deploy` кладе образ `:<sha>`
у GHCR і викликає deploy hook Render → Render переводить трафік після `/ready` 200, а
`deploy` чекає `/version` = SHA. `workflow_dispatch` іде тим самим шляхом з будь-якої
гілки, тож гілку лаби 4 можна викотити до мерджу (крит. 11).

## 2. CI — `.github/workflows/ci.yml` (крит. 1–3, 15)

`name: CI`; тригери — `pull_request` і `push` з `branches: [main]`, `workflow_dispatch`
(007, п. 22). Фільтрів `paths` немає: інакше обов'язкові перевірки висять у Pending
(V, [gh-rules]).

| Job = контекст | Крит. · ID | Кроки (`npm run …`) після checkout і setup-node | Тайм-аут `[AI]` |
|---|---|---|---|
| `style` | 1 · C1, C3 | `npm ci`; `format:check`; `hygiene` | 10 хв |
| `lint` | 1 · C2 | `npm ci`; `lint` | 10 хв |
| `build` | 1 · C5–C8 | `npm ci`; `typecheck`; `boundaries`; `smoke` | 15 хв |
| `test` | 1, 3 · C11, C13, C14 | `npm ci`; `test:api`; `coverage`; `npm test` | 30 хв |
| `commits` | 1, 4 · C4 | розд. 3; `fetch-depth: 0`; без `npm ci` | 10 хв |
| `image` | 1 · C16 | `docker build` і smoke (розд. 5.1) | 20 хв |
| `migrations` | 1, 5 · C17 | `npm ci`; `lint:migrations` (розд. 8) | 10 хв |
| `deploy` (не обов'язковий) | 8–11 | розд. 5.2; `needs` — усі 7; не на `pull_request` | 25 хв |

- **Ті самі команди (крит. 2):** кожен крок `npm run check` і hook-ів виконує рівно один
  job окремим `run:`; unit-тести — усередині `coverage` і `npm test`. Крит. 2 стосується
  лише перевірок із check і hook-ів; `image` і `deploy` там немає, бо їм потрібен Docker
  (009, п. 30).
- **Раннер** `ubuntu-24.04` (`ubuntu-latest` переходить на 26.04, V); `actions/setup-node`
  з Node 24 і `cache: npm`; actions — за мажорною версією (`checkout@v7` — V, решта — U).
- **Supabase для `npm test` (крит. 3)** — як локально: `npm run db:start` →
  `npx supabase start` з devDependency (ADR-0020, 0024); `supabase/setup-cli` — ні `[AI]`.
- **Права:** `contents: read`; `deploy` — ще `packages: write` (V, [ghcr]) і єдиний бачить
  секрет `RENDER_DEPLOY_HOOK_URL`. **Concurrency** лише в `deploy`:
  `group: deploy-staging`, `cancel-in-progress: false` (V); прогони PR не скасовуються,
  щоб кожен червоний прогін демо-PR дійшов до кінця `[AI]`.
- **Межі CI (крит. 15):** `test` бачить лише локальний Supabase раннера; `deploy` — лише
  GHCR, hook і публічну адресу стейджу (`env: STAGING_URL` у YAML `[AI]`).

## 3. Job `commits` (крит. 4)

Діапазон `git rev-list --reverse`: `pull_request` — `origin/main..<pull_request.head.sha>`
(`base.sha` може відставати, V); `push` у `main` — `<before>..<after>` (merge-коміт
`Merge pull request …` C4 пропускає), а якщо `before` з нулів — лише `<after>`;
`workflow_dispatch` — `origin/main..HEAD` (на `main` — «0 комітів», код 0).

Для кожного SHA: `git log -1 --format=%B` → `$RUNNER_TEMP/msg` →
`npm run commit-msg -- "$RUNNER_TEMP/msg" || failed=1`; наприкінці `exit $failed`, тож у
лозі всі погані коміти, а не перший `[AI]`. Список SHA — окремим присвоєнням під
`set -euo pipefail`: помилка git дає провал, а не «0 комітів» (checks.md).

## 4. Ruleset і налаштування репо (крит. 6, 7)

Ruleset лежить у репо як `.github/rulesets/main.json` (009, п. 28). Застосовує автор
(потрібен admin; агент — лише з явного дозволу) після першого прогону на PR і до демо-PR:
`gh api -X POST repos/fufushka/splittrip/rulesets --input .github/rulesets/main.json`;
оновлення — `-X PUT …/rulesets/<id>`. Вміст (V, [gh-rules]): `target: branch`,
`enforcement: active`, `conditions.ref_name.include: ["~DEFAULT_BRANCH"]`,
`bypass_actors: []` (правила діють і на власника); rules — `deletion`, `non_fast_forward`,
`pull_request` (`required_approving_review_count: 0`, `allowed_merge_methods: ["merge"]`)
і `required_status_checks` (strict; 7 контекстів `style`…`migrations`,
`integration_id: 15368` `[AI]`).

`deploy` не обов'язковий: на PR його пропускає `if:`, а пропущений job GitHub зараховує як
Success (V); прогони dispatch обов'язкових перевірок не закривають (V). Мердж-методи
(крит. 7, V): `gh api -X PATCH repos/fufushka/splittrip -F allow_merge_commit=true
-F allow_squash_merge=false -F allow_rebase_merge=false`.

## 5. CD (крит. 8–12, 14)

### 5.1. Образ і job `image`

| Що | Рішення |
|---|---|
| Стадії | `node:24-slim AS build`: `npm ci --ignore-scripts`, `npm run build`; runtime `node:24-slim`: `npm ci --omit=dev --ignore-scripts` (інакше `prepare: husky` валить збірку) |
| В образі | `dist/`, `db/` (розд. 7.1), prod `node_modules`; без `squawk-cli` і `supabase` |
| `ENV HOST=0.0.0.0` | Render вимагає `0.0.0.0` (V, [render-web]); `PORT` дає Render |
| `ARG`/`ENV APP_VERSION` | повний `$GITHUB_SHA`; без arg → `unknown` |
| Решта | `--platform linux/amd64` (V, [render-image]); `LABEL org.opencontainers.image.source` (V, [ghcr]); `USER node` `[AI]`; `CMD ["node","dist/main.js"]` |
| `.dockerignore` | білий список `[AI]`: `*`, `!package.json`, `!package-lock.json`, `!tsconfig*.json`, `!src/`, `!db/` — `.env` і ключі в контекст не потрапляють (крит. 14) |

**Job `image`** працює на всіх подіях, без публікації. Після `docker build --platform
linux/amd64 --build-arg APP_VERSION=$GITHUB_SHA -t splittrip:$GITHUB_SHA .` іде smoke
(009, п. 25): `docker run -d --name smoke -p 3000:3000 -e STORAGE=memory -e PORT=3000
splittrip:$GITHUB_SHA`;
`GET http://127.0.0.1:3000/health` щосекунди до 200, не довше 30 с `[AI]`; `/version` має
повернути `$GITHUB_SHA`, інакше `docker logs smoke` і провал. Окремий крок з
`if: always()` — `docker rm -f smoke`.

### 5.2. Job `deploy` (крит. 8–10)

1. `docker login ghcr.io` з `GITHUB_TOKEN` через `--password-stdin` `[AI]`;
   `docker build`, як в `image`, з тегом `ghcr.io/fufushka/splittrip:$GITHUB_SHA` і
   `docker push`. Образ збирається вдруге, бо крит. 8 вимагає збірки в `deploy` `[AI]`.
2. Hook (V, [render-hooks]): `curl -sS -o resp.json -w '%{http_code}' --get
   --data-urlencode "imgURL=ghcr.io/fufushka/splittrip:$GITHUB_SHA"
   "$RENDER_DEPLOY_HOOK_URL"`. 200 → друкуємо `deploy.id`; 202 (інший деплой у черзі) →
   до опитування; інше → провал. URL з ключем у лог не потрапляє.
3. Кожні 5 с `GET $STAGING_URL/version` з `--max-time 90` (перший запит будить сервіс, V);
   кожна відповідь — рядок «час · код · version» у лозі (доказ крит. 13). Зелений, коли
   `version` = SHA і `/ready` = 200; інакше за 10 хв від кроку 2 — провал (крит. 10).

### 5.3. Перший запуск і деплой гілки до мерджу (крит. 9, 11)

1. Відкрити PR лаби 4 — після першого прогону GitHub знає workflow.
2. `gh workflow run <id> --ref feature/lab4-ci-cd`, `id` — з `gh api …/actions/workflows`
   (V, [gh-events]). Прогін кладе `:<sha>` у GHCR і падає на hook: секрету ще немає.
3. GHCR → Package settings → Public (перша публікація приватна, змінити — лише в UI, V).
4. Створити сервіс Render (розд. 6); Deploy Hook → `gh secret set RENDER_DEPLOY_HOOK_URL`.
5. Ще раз dispatch → `deploy` зелений → звіт `11-deploy-dispatch.txt`; після мерджу —
   коментар у PR з посиланням на прогін push у `main`.

Тлумачення крит. 9 (009, п. 30): «тегів із PR немає» = немає тегів із прогонів
`pull_request`; тег від dispatch гілки лаби 4 допустимий. Кожен тег відповідає прогону
`push` чи `workflow_dispatch`, і звіт 09 це показує.

## 6. Render і секрети (крит. 12–14)

Render налаштовується вручну в Dashboard (009, п. 28): Web Service з образу,
`splittrip-staging` `[AI]`, план Free (I, [render-free]), без registry credential,
**Health Check Path `/ready`** (004, п. 15). Нова версія отримує трафік лише після
зеленого health check; якщо за 15 хв його немає, деплой скасовується, а трафік лишається
на старій версії (V, [render-health], [render-deploys]).

| Змінна env Render | Значення на стейджі | Хто читає |
|---|---|---|
| `STORAGE` | `postgres` | `compose.ts` |
| `DATABASE_URL` | transaction pooler `…:6543/postgres` | пул застосунку (ADR-0015) |
| `MIGRATION_DATABASE_URL` `[AI]` | session pooler `…:5432/postgres` | структура, seed, фон |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | проєкт лаби 2 (003, п. 7) | `auth` |
| `SEED_OWNER_ID` | UUID демо-користувача, лише на стейджі | seed (7.3) |
| `LOG_LEVEL`, `PORT` | `info`; `PORT` ставить Render | `http`, `main.ts` |
| `HOST`, `APP_VERSION` | лише в образі: значення з Render перекрило б SHA | `main.ts`, `system` |

Два URL: прямого з'єднання (IPv6) Render не має (V, [supa-connect]), transaction pooler
губить session lock і `SET` (V), тож міграції й фон — через session pooler
(V, [render-supabase]); з'єднань 10 + 1 + 1, у межах Nano (V).

**Секрети (крит. 14)** — лише в env Render; демо-користувача автор створює через
`POST /auth/signup` на стейджі, його `id` кладе в `SEED_OWNER_ID`.
**Інтернет (крит. 12):** `curl -s https://splittrip-staging.onrender.com/version` з машини
автора (адресу дасть Render). **Blue-green (крит. 13),** звіт `[AI]`:
`healthCheckPath = /ready` + лог опитування з 5.2 (усі 200, версія стара → нова) + подія
Render «Deploy live».

## 7. Старт контейнера й міграції (крит. 16–22)

### 7.1. Каталоги й облік `[AI]`

| Каталог | Крок | Коли | Транзакція | Ім'я в `schema_migrations` |
|---|---|---|---|---|
| `db/migrations/NNNN-*.sql` | структура; 0001–0003 не змінюються | до HTTP | на файл | `0004-….sql` |
| `db/data/NNNN-*.sql` | **один** оператор-батч, повтор до 0 рядків | фон | на батч | `data/0001-….sql` |
| `db/indexes/NNNN-*.sql` | **один** `CREATE [UNIQUE] INDEX CONCURRENTLY IF NOT EXISTS <ім'я>` | фон, після даних | ні | `indexes/0001-….sql` |
| `db/seed/*.sql` | демо-дані стейджу | до HTTP, з `SEED_OWNER_ID` | так | не обліковується |

Облік — у наявній `schema_migrations` (нова таблиця потребувала б RLS), тип кроку видно з
префікса; рядки 0001–0003 не змінюються. Хеш перевіряється для всіх кроків (ADR-0020):
змінений застосований файл, ім'я не за `FILE` чи індексний файл без імені індексу —
помилка до HTTP. Обов'язковий лише `db/migrations`; якщо `data/`, `indexes/` чи `seed/`
немає — 0 кроків (`.gitkeep` відхилить C3).

### 7.2. Послідовність старту і структура (крит. 16, 22)

`composeApp()` у `compose.ts`: `createPostgresStorage` (пул 6543, `select now()`) →
`buildServer` (ставить логер: до нього `context.log` нічого не пише) →
`prepareDatabase(dbDir, SEED_OWNER_ID)` на з'єднанні `max: 1` через session pooler
(структура → хеші й план фону → seed) → `App { server, startBackground, close }`. Далі
`main.ts` робить `listen(HOST, PORT)` і `void app.startBackground()` (7.4). Помилка
`prepareDatabase` закриває сервер і пул, `main.ts` виходить з кодом 1 (крит. 9 лаби 2),
і Render лишає стару версію.

- `ComposeOptions.dbDir` (типово `'db'`, відносно cwd) потрібен тестам `[AI]`.
  `App.startBackground()` повертає Promise: `main.ts` його не чекає, тести чекають. На
  `STORAGE=memory` немає ні міграцій, ні seed, ні фону.
- **URL міграцій** (009, п. 24): `MIGRATION_DATABASE_URL ?? DATABASE_URL`; якщо це
  transaction pooler (`:6543/`, та сама евристика, що для `prepare`) — `ConfigError` і
  код 1 до HTTP.
- **Лог старту (крит. 22)** — три рядки: `structure: none pending`,
  `seed: skipped|applied`, `background: data 0, indexes 0`.

**Структура** — транзакція на файл: `pg_advisory_xact_lock(2_026_024)` (як зараз, до
тайм-аутів: друга копія чекає першу, а не падає) → `set_config('lock_timeout', '3000',
true)` і `set_config('statement_timeout', '30000', true)` `[AI]` → файл і запис в облік.
Будь-яка помилка, зокрема `55P03`, стає `MigrationError` з іменем файлу й SQLSTATE;
код ≠ 0 ще до `listen`.

### 7.3. Seed (крит. 17)

Якщо `SEED_OWNER_ID` задано, `db/seed/*.sql` виконуються за іменем в одній транзакції
після `set_config('splittrip.seed_owner_id', $1, true)`; SQL читає
`current_setting(…)::uuid` (невалідний UUID → помилка, код ≠ 0).
`db/seed/0001-demo-trip.sql`: поїздка, 3 учасники, витрати `equal` і `exact` з частками,
переказ — за I1–I6; id фіксовані, `on conflict do nothing`. Seed іде на кожному старті й
не обліковується (009, п. 27). Без змінної — `seed: skipped`; на prod її не задаємо.

### 7.4. Фоновий виконавець (крит. 18–20)

1. Порожній план → `background: data 0, indexes 0`, з'єднання не відкривається.
2. Окремий клієнт на URL міграцій: `max: 1`, `idle_timeout` вимкнено; `sql.reserve()` дає
   одну сесію для lock, `SET` і роботи (V); у ній `SET statement_timeout = 0` (V).
3. `pg_try_advisory_lock(2_026_025)` — без очікування й з іншим ключем, ніж у структури
   (інакше CIC і `pg_advisory_xact_lock` чекають одне одного). Lock зайнятий →
   `background: lock busy`, повтор кожні 30 с (009, п. 26).
4. Дані: батч — транзакція з `lock_timeout` 3 с і `statement_timeout` 60 с `[AI]`, лог
   `{ step, batch, rows }`; 0 рядків → облік; понад 10 000 батчів → помилка `[AI]`.
5. Індекси — за `pg_index.indisvalid` для `to_regclass(<ім'я>)`: немає → файл; `false` →
   `DROP INDEX CONCURRENTLY IF EXISTS`, потім файл; `true` → лише облік. Після файлу
   `indisvalid` перевіряється ще раз (V) і тоді — облік.
6. Помилка кроку → `log.error({ step, code })`; решта кроків пропускається, lock
   знімається, клієнт закривається. `/ready` лишається 200, бо питає пул застосунку.
   Повтор — на наступному старті (крит. 20).

### 7.5. Зупинка посеред кроку (крит. 21)

`App.close()` → `AbortSignal` → `query.cancel()` поточного запиту (чи пройде через
Supavisor — U) → `sql.end({ timeout: 5 })` → сервер і пул. Перерваний батч відкочується;
перерваний CIC лишає INVALID-індекс, і наступний старт його перебудує (7.4, п. 5); session
lock зникає разом із сесією (V). Нова версія, що змінює таблицю, на якій стара ще будує
індекс, впаде на `lock_timeout` — звідси правило в migrations.md (розд. 11).

### 7.6. Межі модулів (C6)

Нових модулів і стрілок немає: SQL і `postgres` лишаються в `storage` (`migrate.ts` з
тайм-аутами й обліком за префіксами, нові `seed.ts` і `background.ts`, експорти через
`storage/index.ts` — `prepareDatabase`, `startBackground` `[AI]`); порядок старту — у
`compose.ts` і `main.ts`. `.dependency-cruiser.cjs` і посилання C6 на лабу 2 ті самі.

## 8. squawk (крит. 5; 004, п. 11; 007, п. 20)

- `squawk-cli` у devDependencies з точною версією `[AI]`; `package-lock.json` має містити
  `@squawk-cli/linux-x64` (npm/cli#4828, V). `.squawk.toml`: `pg_version = "17"` (як
  `supabase/config.toml`), `excluded_rules = ["require-lock-timeout",
  "require-statement-timeout"]` — тайм-аути ставить раннер (7.2, 7.4); решта — типові.
- `npm run lint:migrations` = `node scripts/lint-migrations.ts` `[AI]` замість
  `--no-error-on-unmatched-pattern`. `squawk --version` не запустився чи ≠ 0, або немає
  `db/migrations` → код 2 («не вдалося перевірити»). Структура з номером ≥ 0004 — з
  `--assume-in-transaction` (0001–0003 пропускаються за номером, крит. 5, а не через
  `excluded_paths`); `db/data` і `db/indexes` — з `--no-assume-in-transaction`. Порожня
  група → «немає файлів»; squawk ≠ 0 → код 1; файли — явним списком через `spawn`.
- Де працює: у `check` — після `lint`; `pre-commit` = `lint-staged && npm run hygiene &&
  npm run lint:migrations`; job `migrations`. Seed і фікстури не перевіряються `[AI]`.

## 9. Тести міграцій (крит. 16–22; spec: на `run_<id>` з фікстурами)

`test/api/startup-migrations.test.ts`, на `memory` пропускається. Кожен тест — своя база
`mig_<uuid>` (адмін-URL прогону, видалення в `after` з `force`; advisory locks діють у
межах бази). Застосунок — `composeApp({ env, dbDir: 'test/fixtures/db/<сценарій>',
logStream })` і за потреби `startBackground()`; перевіряються логи, `schema_migrations`,
`pg_index`, `/ready` через `inject`.

| Крит. | Фікстура / дані | Як імітується | Очікування |
|---|---|---|---|
| 16 | `structure-error/migrations/{0001-t,0002-broken}.sql` | синтаксична помилка | `MigrationError` з `0002`; в обліку лише `0001` |
| 16 | `lock-timeout/migrations/0001-add-column.sql` | тест тримає `lock table t in access share mode` у транзакції | `55P03` за ≥ 3 і < 10 с; облік порожній |
| 17 | справжній `db/` | `SEED_OWNER_ID` = користувач локального Supabase Auth | поїздка є до `listen`, баланси через API: Σ = 0; повторний старт — ті самі кількості; без змінної — нічого; `not-a-uuid` — відмова |
| 18 | `background/`: `t` + 2500 рядків, `data/0001-fill.sql` (`limit 1000`), `indexes/0001-t-v.sql` | транзакція зі знімком тримає CIC | `/ready` 200 під час очікування; батчі 1000, 1000, 500, 0; індекс валідний; обидва кроки в обліку |
| 19 | та сама | два `composeApp` на одній базі, кожен зі своєю сесією `[AI]` | `step executing` в одного, `lock busy` в іншого |
| 20 | `bg-failure/data/0001-gated.sql` (читає `gate`) | таблиці `gate` немає | лог `42P01`, `/ready` 200, запису немає; після створення `gate` наступний старт виконує крок |
| 21 | `invalid-index/indexes/0001-t-v-key.sql` (unique) | тест сам запускає CIC на дублікатах (`23505` → INVALID), потім прибирає дублікати | старт: drop, перебудова, валідний індекс, облік; `close()` посеред CIC ≤ 10 с, наступний старт — валідний індекс |
| 22 | справжній `db/` поверх 0001–0003 | повторний старт | лог трьох рядків із розд. 7.2 |

Код ≠ 0 уже доводить тест `fail-fast` лаби 2: будь-яка відмова `composeApp` дає код 1.
Нового етапу в `npm test` (ADR-0024) немає: файл іде на етапі 5 і в C12; `run-db.ts` не
змінюється. Лог крит. 22 видно в `coverage/e2e-app.log` (етап 6).

## 10. Демо-PR (крит. 23; 007, п. 21)

Гілка `demo/lab4-ci-audit` від `feature/lab4-ci-cd`, PR у `main` (009, п. 29), коли
ruleset застосовано і PR лаби 4 зелений. Коміти-порушення — на сервері (`gh api
…/contents` або веб GitHub): локальні hook-и відхилили б сценарії 1–4 і 6, а `--no-verify`
заборонено; повідомлення — за commits.md. Revert — `git revert` локально або `gh api`.

| # | Job | Порушення (червоний лише цей job) |
|---|---|---|
| 1 | `style` | зайві пробіли в `src/modules/money/index.ts` |
| 2 | `lint` | невикористана змінна всередині функції (у tsconfig немає `noUnusedLocals`) |
| 3 | `build` | `import '../system/index.ts'` у `money` → C6 (помилку типів зловив би й `test`) |
| 4 | `test` | хибне очікуване значення в одному `test/unit/*.test.ts` |
| 5 | `image` | `COPY no-such-file ./` у `Dockerfile` |
| 6 | `migrations` | `db/migrations/0004-demo-index.sql`: `create index … on trips (created_at);` |
| 7 | `commits` | коміт `update readme` через `gh api`, без revert |

Для кожного сценарію: `gh run view <run> --log-failed`; `gh pr view <PR> --json
mergeStateStatus` → `BLOCKED` (V); revert → зелений прогін. Сценарій 7 закінчується
`gh pr close`, а `gh pr view --json state,mergedAt` показує `CLOSED` і `null`.

## 11. Стандарти (крит. 24) — що змінюється

- **checks.md 0.6 `[AI]`:** нові **C16** «Образ» (`docker build` і smoke; CI `image`;
  блокує мердж) і **C17** «Міграції» (`npm run lint:migrations`; pre-commit, check, CI
  `migrations`; блокує коміт і мердж); C1–C8, C11, C13: «Коли» + CI, «Блокує» + мердж;
  C4 — ще й у CI; C14 — у CI `test`, блокує мердж. Відмови C16, C17 доводить демо-PR.
- **DoD 0.4** (007, п. 23): зелений прогін CI на PR замінює звіти «чистий клон» і
  `npm-test.txt`; мутації — лише якщо лаба змінює доменний код.
- **commits.md 0.3:** `main` захищає ruleset з `.github/rulesets/main.json`; C4 — ще й у
  CI; гілки `demo/labN-<slug>` закриваються без мерджу (009, п. 28, 29).
- **repository.md 0.3:** дозволити `Dockerfile` і `.dockerignore` (і в `check-hygiene.ts`
  `ALLOWED_EXTENSIONLESS`).
- **`standarts/migrations.md` 0.1 `[AI]`** (+ рядок у `standarts/README.md`): каталоги й
  формати з 7.1; expand → contract (rename і drop — у два релізи, `NOT NULL` — через
  nullable і бекфіл); індекси — лише в `db/indexes`; тайм-аути ставить раннер;
  застосований файл не редагується; таблицю не змінюють, поки на ній будується індекс;
  перевірка — C17.

## 12. Звіти, README, ADR, DEFENSE (крит. 25, 26)

Звіти — `docs/specs/lab4-ci-cd/reports/*.txt`, перший рядок — `# Відтворити: <команда>`.

| Файл | Крит. | Команда |
|---|---|---|
| `01-ci-pr-green.txt` | 1–3 | `gh run view <run> --json jobs` |
| `06-ruleset.txt`, `07-merge-methods.txt` | 6, 7 | `gh api …/rulesets/<id>`; `gh api repos/… --jq '{allow_merge_commit,allow_squash_merge,allow_rebase_merge}'` |
| `09-ghcr.txt` | 9 | `gh api users/fufushka/packages/container/splittrip` (`visibility`, теги); `gh run list --json headSha,event` |
| `11-deploy-dispatch.txt` | 8, 10, 11 | `gh run view <run> --log --job <deploy>` |
| `12-staging-version.txt` | 12 | `curl -s <staging>/version` |
| `13-zero-downtime.txt` | 13 | розд. 6 |
| `14-secrets.txt` | 14 | `gh secret list`; `docker image inspect … --format '{{json .Config.Env}}'` |
| `15-ci-boundaries.txt` | 15 | `git grep -nIiE "ssh\|supabase\.co\|pooler\.supabase\|postgres(ql)?://" -- .github/` |
| `22-staging-startup-log.txt` | 22 | логи Render за час старту |
| `23-demo-0N-<job>.txt` ×7 | 23 | розд. 10 |

README (крит. 25): адреса стейджу й посилання на DEFENSE лаби 4; `squawk-cli` з «навіщо»
(лінтер міграцій Postgres, перевірка C17); `npm run lint:migrations`, розділ CI/CD, змінні
Render; `.env.example` — `MIGRATION_DATABASE_URL`, `SEED_OWNER_ID`. ADR 0025–0029 пише
оркестратор. `DEFENSE.md` пише автор (крит. 26); §4 спирається на звіт 12.

## 13. Ризики, що лишаються

- Zero-downtime і health check для image-сервісу на Free (I) — перевіряє перший деплой і
  звіт 13; якщо ні — spec-fix.
- 5 GB трафіку на місяць без картки (V, [render-pricing]) — опитуємо лише під час деплою.
- Supabase Free засинає після 7 днів без активності (V) — автор відновлює проєкт до демо.
- Postgres у хмарі не 17 (U) — `show server_version` → `pg_version` у `.squawk.toml`.

## 14. Розбіжності з кодом

1. `main.ts` слухає `127.0.0.1`; C3 і repository.md 0.2 відхиляють `Dockerfile` і
   `.dockerignore`; `prepare: husky` ламає `npm ci --omit=dev` — закривають розд. 5.1, 11.
2. `migrate.ts` не ставить тайм-аутів і на старті застосунку не викликається (7.2).
3. `context.log` нічого не пише до `buildServer` (7.2).
4. `idle_timeout: 30` у `connect()` загубив би фоновий lock (7.4, п. 2).
5. `cloud-run.ts` тепер проходитиме стартові міграції: з хмарним `.env` на `:6543` йому
   потрібен `MIGRATION_DATABASE_URL` (009, п. 24).

## 15. Порядок реалізації

Стандарти й ADR (окремими комітами, до коду) → старт, міграції й тести (крит. 16–22) →
squawk → образ разом із C3 → `ci.yml` → PR → ruleset і PATCH → перший запуск CD (5.3) →
демо-PR → README, DEFENSE (пише автор), мердж. Файли названо у відповідних розділах.

[render-image]: https://render.com/docs/deploying-an-image
[render-hooks]: https://render.com/docs/deploy-hooks
[render-health]: https://render.com/docs/health-checks
[render-deploys]: https://render.com/docs/deploys
[render-web]: https://render.com/docs/web-services
[render-free]: https://render.com/docs/free
[render-pricing]: https://render.com/pricing
[render-supabase]: https://render.com/articles/how-to-connect-a-render-service-to-supabase-postgres
[supa-connect]: https://supabase.com/docs/guides/database/connecting-to-postgres
[gh-events]: https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows
[gh-rules]: https://docs.github.com/en/rest/repos/rules
[ghcr]: https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry
