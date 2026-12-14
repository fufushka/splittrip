# Архітектура SplitTrip — лаба 5 (аудит продуктивності)

Статус: чернетка (фаза 2) · Вхід: [spec.md](spec.md) (прийнято, `92a0ac9`); рішення автора —
`ai/lab5/002`, `003`, `005`, `007`, `009` (питання — `001a`, `002a`, `004a`, `006a`, `008a`;
намір — `004`; припущення `003a` прийнято в `004`). Факти перевірено 2026-12-15: **V** — є в
документації (посилання внизу), **I** — висновок, **U** — не перевірено; I і U перевіряє
перший сеанс реалізації (розд. 20). `[AI]` — вибір агента, якого немає ні в spec, ні у
відповідях автора.

Розвиває [лабу 2](../lab2-api-db/architecture.md) і [лабу 4](../lab4-ci-cd/architecture.md).
HTTP API не змінюється, тож `contract.md` не потрібен. Етап 1 (виміри «до», розд. 2–9) не
змінює модулів і меж C6; етап 2 (розд. 10–15) — загальний дизайн, який деталізує
spec-fix-01: модуль для винесення spec не називає (002, п. 8).

## 1. Терміни

Окремого глосарію немає; нові слова цього документа:

- **Серія** — «до» або «після»: ті самі сценарії, дані й методика (крит. 12).
- **Сценарій навантаження** — типовий, стрес або стейдж (spec, «Сценарії й методика»). Не
  плутати зі «сценаріями 1–13» лаб 1–2 (сценарії використання); тут вони — **операції**
  суміші: `get_trip`, `get_balances`, `get_settlements`, `post_expense`, `post_transfer`.
- **Повтор** — одне з п'яти вікон по 60 с; **вікно виміру** — повтори 1–5 без прогріву.
- **VU-власник** — віртуальний користувач k6 з токеном власника (005, п. 17).
- **Пакет** = «бібліотека» з умови й наміру (`001`, `004`): workspace `packages/<name>/`
  (крит. 7). Розбіжність лише в слові, не в змісті.

## 2. Два етапи (крит. 6, 12)

```mermaid
flowchart LR
  T[інструменти вимірів<br/>розд. 3–7] --> B[серія «до»:<br/>load, profile, db, стейдж]
  B --> S[selection.md:<br/>правило → модуль]
  S --> F[spec-fix-01<br/>прийнято автором]
  F --> P[пакет + DI + C6<br/>розд. 10–12]
  P --> X[усунення + тест-захист<br/>розд. 13]
  X --> A[серія «після»<br/>і порівняння, розд. 14]
```

Етап 1 змінює `src/` лише в одному місці — `onQuery` отримує ще й параметри (розд. 7,
розбіжність 1; 009, п. 29), і робить це до вимірів «до».

## 3. Стенд (крит. 1–4, 12; 002, п. 4–6; 003, п. 13)

Windows + Docker Desktop (WSL2). Локальний Supabase — `npm run db:start` (Postgres `54322`,
API `54321`, ADR-0020). Усе інше — контейнери, які піднімає й прибирає оркестратор
`scripts/perf/load.ts` (як `test-all.ts`: `finally` прибирає й після падіння).

```mermaid
flowchart LR
  subgraph host[Windows: npm run load / profile]
    O[scripts/perf/*.ts]
  end
  subgraph sn[мережа supabase_network_splittrip]
    DB[(supabase_db_splittrip<br/>perf, perf_tpl_*)]
    K[supabase_kong_splittrip:8000<br/>→ Auth]
    subgraph ns[netns контейнера st-perf-net]
      N[st-perf-net:<br/>forward.ts 127.0.0.1:54321]
      A[st-perf-app<br/>--cpus=1 --memory=512m]
      L[st-perf-k6<br/>grafana/k6]
    end
  end
  O -- "127.0.0.1:54322 (seed, скидання, pg_stat_statements)" --> DB
  O -- "127.0.0.1:3300 → :3000 (/ready, /version)" --> A
  L -- "127.0.0.1:3000" --> A
  A -- "127.0.0.1:54321" --> N --> K
  A -- "supabase_db_splittrip:5432/perf" --> DB
```

| Контейнер `[AI]` | Образ | Мережа | Що робить |
|---|---|---|---|
| `st-perf-net` | `splittrip:<sha>`, команда `node /perf/forward.ts` | `supabase_network_splittrip`; `-p 127.0.0.1:3300:3000` | тримає netns; TCP `127.0.0.1:54321` → `supabase_kong_splittrip:8000` |
| `st-perf-app` | `splittrip:<sha>`, CMD образу | `--network container:st-perf-net`; `--cpus=1 --memory=512m` | застосунок |
| `st-perf-k6` | `grafana/k6:<точна версія>` | `--network container:st-perf-net` | сценарій, `BASE_URL=http://127.0.0.1:3000` |

- **Env застосунку:** `STORAGE=postgres`, `DATABASE_URL=postgres://postgres:postgres@supabase_db_splittrip:5432/perf`,
  `SUPABASE_URL=http://127.0.0.1:54321`, `SUPABASE_ANON_KEY` (з `supabase status -o env`, у
  лог і звіт не потрапляє), `LOG_LEVEL=info` (як на стейджі, лаба 4, розд. 6), `PORT=3000`;
  `HOST` і `APP_VERSION` — з образу. `DATABASE_URL` без `:6543`, тож `prepare: true` і
  `MIGRATION_DATABASE_URL` не потрібна (`compose.ts`).
- **Чому forwarder.** `createSupabaseAuth` бере issuer з `SUPABASE_URL`
  (`auth/supabase.ts:43`), а токени локального Auth мають `iss`
  `http://127.0.0.1:54321/auth/v1` (`external_url` за замовчуванням, `config.toml`; I). З
  `host.docker.internal` перевірка `iss` відхилила б кожен токен (401). Forwarder дає
  контейнеру ту саму адресу, без зміни коду й конфігу; через нього йдуть лише JWKS (кеш
  `jose`) і логіни в setup. Варіанти — кандидат ADR 6.
- **Чому спільний netns.** k6 → застосунок і застосунок → Postgres ідуть мережею Docker, а
  не через проксі портів Windows; публікується лише порт для `/ready` і `/version` з хоста.
  Імена `supabase_*_splittrip` — конвенція Supabase CLI (I); їх перевіряє `docker network
  inspect` на старті, інакше код 2.
- **Файли в контейнери** — `docker create` → `docker cp` → `docker start`, результати —
  `docker cp` назад, без bind mount (права й шляхи Windows) `[AI]`. Сирі результати —
  `coverage/perf/<серія>-<сценарій>/`: тека вже в `.gitignore` і в C3, як лог E2E і HTML
  Stryker лаби 3; `.cpuprofile` не комітиться (005, п. 21).

### 3.1. Образ і `/version` (крит. 1–4; 002, п. 4)

Оркестратор: `git rev-parse HEAD` → якщо `git status --porcelain -- src packages db
package.json package-lock.json tsconfig*.json Dockerfile .dockerignore` не порожній — код 2
`[AI]` (образ мав би не той SHA) → `docker build --platform linux/amd64 --build-arg
APP_VERSION=<sha> -t splittrip:<sha> .` за Dockerfile лаби 4 → після старту
`GET http://127.0.0.1:3300/version` має дорівнювати `<sha>`, інакше код 2. Значення йде в
заголовок кожного звіту вимірів. Коміт «до» — гілка з інструментами вимірів, код
застосунку — як у `main`, крім `onQuery` (розд. 7).

## 4. Дані (крит. 5, 12; 003, п. 14; 005, п. 17, 20, 23)

### 4.1. Користувачі

`owner_id` без FK на `auth.users` (`0001-init.sql`), тож справжніми користувачами Auth
мають бути лише власники, від імені яких працюють VU: `perf-vu-01…50@example.com`
(типовий) і `perf-stress@example.com` (стрес) `[AI]`. `scripts/perf/users.ts` створює їх
через `POST /auth/v1/signup` локального Auth (або логіниться, якщо вже є) і повертає `id`.
Пароль — константа в коді лише для локального Supabase, як `PASSWORD` у `harness.ts`
`[AI]`; паролі стейджу — розд. 9.

### 4.2. Генератор (`scripts/perf/seed.ts`)

| Що | Значення | Джерело |
|---|---|---|
| Власники | 1 000: №1–50 — VU-власники, №51 — власник стресу, решта — UUID генератора без Auth | 003, п. 14; `[AI]` |
| Поїздки | 5 на власника (5 000) + 3 великі у №51; усі `open`, `UAH`; `created_at` — 2025 рік; id — UUIDv7 з цього часу | spec «Дані»; 3 великі — 009, п. 28; решта `[AI]` |
| Учасники | 4–8 на поїздку (≈ 30 000) | spec |
| Витрати | 100–300 на поїздку, рівномірно (≈ 1 млн); у великих — 2 000; 80% `equal`, 20% `exact`, частки — на всіх учасників (≈ 6 млн) | spec; 009, п. 28 |
| Перекази | 0–10 на поїздку | 009, п. 28 |

- **Детермінізм.** Значення — функції номера рядка (`md5`/`hashtext` у SQL), без
  `random()`; генерація — `insert … select … generate_series` на сервері, транзакція на
  250 поїздок `[AI]` (черга відкладених FK — 0003 — лишається малою). Однакові дані між
  серіями дає та сама машина: id користувачів Auth зберігаються в базі `postgres`.
- **Інваріанти.** Після генерації — SQL-перевірки I1 (Σ часток = сумі), I3, I4, I6 і
  `GET …/balances` на вибірці (Σ = 0); порушення → код 2.
- **Схема — кодом застосунку:** `prepareDatabase(url, 'db', undefined)` (структура) →
  генерація → `startBackground` (кроки `db/data`, `db/indexes` на заповнених таблицях, з
  обліком) → `VACUUM ANALYZE`. Тож застосунок на старті бачить `structure: none pending` і
  `background: data 0, indexes 0`; оркестратор перевіряє ці рядки логу.

### 4.3. Скидання перед кожним сценарієм серії (005, п. 23)

Шаблон `perf_tpl_<hash>`, де `hash` — SHA-256 від версії генератора, вмісту
`db/{migrations,data,indexes}/*.sql` і `id` користувачів (перші 12 hex) `[AI]`. Немає
шаблону — `seed.ts` будує його (раз). Скидання: `drop database if exists perf with
(force)` → `create database perf template perf_tpl_<hash> strategy file_copy`. Новий
індекс етапу 2 (`db/indexes`, spec «Обмеження») змінює `hash`, тож «після» отримує новий
шаблон з тими самими даними й уже збудованим індексом, а не будує його у фоні під час виміру.
`run_<id>` тестів і база `postgres` (`db:migrate`) не зачіпаються.

| Варіант (кандидат ADR 4) | Оцінка на скидання (I) | Плюси | Мінуси |
|---|---|---|---|
| Копія шаблону, `FILE_COPY` | 5–20 с (копія ~1,5 ГБ + 2 чекпойнти, V [pg-createdb]) | побайтово ті самі дані; статистика й visibility map копіюються | ще ~1,5 ГБ на шаблон; до шаблону не можна бути підключеним (V) |
| Повний reseed | 3–5 хв (міграції, ~7 млн рядків, FK, `VACUUM ANALYZE`) | без другої бази | ×4 на серію → 12–20 хв |
| `TRUNCATE` + reseed | 2–4 хв | без міграцій | так само повільно; `TRUNCATE … CASCADE` на всі таблиці |
| `pg_dump` / `pg_restore -j` | 1–3 хв (перебудова індексів і FK) | стандартні інструменти | бінарники — у контейнері БД; повільніше за шаблон |

Тривалість скидання й `count(*)` + контрольна сума (`sum(amount)` витрат і часток) після
нього пишуться в заголовок звіту — доказ «тих самих даних» (крит. 12).

## 5. Навантаження — `npm run load` (крит. 1–3, 12)

`npm run load -- <before|after> [typical|stress|staging]`: без сценарію — типовий, потім
стрес, кожен на щойно скинутій `perf` і новому процесі застосунку (прогрів 30 с — свій
для кожного) `[AI]`. Без `--cpu-prof` (крит. 1).

### 5.1. Сценарії (002, п. 7; 005, п. 17–20; 007, п. 25, 27)

| | Типовий | Стрес | Стейдж (розд. 9) |
|---|---|---|---|
| VU | 50, VU *i* = власник *i* | 5, токен власника №51 | 2 (009, п. 28) |
| Поїздки | 5 поїздок свого власника (100–300 витрат) | велика поїздка №1 (2 000 витрат на старті) | створені в setup (розд. 9) |
| Пауза між діями | 1–3 с, рівномірно | немає | 1–3 с |
| Тривалість | 30 с прогрів + 5 × 60 с | те саме | 30 с прогрів + 120 с |
| Пороги SLO | p95 ≤ 200 мс, p99 ≤ 500 мс, помилок < 1% | немає (003, п. 15) | немає |

**Суміш** (80/20, spec; 009, п. 28): читання — `get_trip`, `get_balances`,
`get_settlements` порівну (≈ 26,7% кожна), записи — `post_expense` 15%, `post_transfer` 5%.
Ітерація VU = одна операція (+ пауза). Вибір операції й поїздки — генератор mulberry32 із
зерном `__VU`, тож послідовність VU повторюється між серіями `[AI]`. Тіла: платник і
учасники — з фікстури; `equal` на всіх учасників; сума 100–1 000 000 копійок; переказ —
двоє різних учасників. Кожен `POST` має `Idempotency-Key: k<VU>-<ітерація>` (009, п. 28),
як клієнт із ретраями (ADR-0019), тож SQL `idempotency.ts` теж міряється.

**Фікстура.** Оркестратор читає з `perf` id поїздок і учасників VU-власників і кладе
`fixtures.json` у контейнер k6 (`open()` у init-контексті). Setup лише логіниться через
`POST /auth/login` застосунку: 50 логінів типового, 1 — стресу (ліміт Auth — 1 000 на 5 хв,
`config.toml`); токен перевіряється на кожному запиті (005, п. 20).

### 5.2. Скрипти k6 і перевірки C1–C5 `[AI]`

`scripts/perf/k6/{typical,stress,staging}.js` + спільний `lib.js` — JavaScript (ES
modules). k6 вміє `.ts` з v0.57, але лише стирає типи без перевірки (V [k6-ts]), а типи для
`tsc` потребували б `@types/k6` — нову npm-залежність. Тож: C1 — Prettier (уже `**/*.js`);
C2 — ESLint без типів (блок `**/*.js` уже є) + `globals` k6 (`__ENV`, `__VU`, `__ITER`) для
`scripts/perf/k6/**`; C3 — звичайні файли з розширенням; C5 — `.js` у `tsc` не входить;
C6 сканує `src` і `packages`. Node-частина (`scripts/perf/*.ts`) — під C1, C2, C5, як
решта `scripts/`.

### 5.3. Вікна, теги й пороги (крит. 2, 3)

Один `constant-vus` на 330 с і один процес k6 на сценарій: один setup, без пауз між
повторами `[AI]`. Кожен запит отримує теги за часом старту ітерації відносно
`exec.scenario.startTime` (I): `win` = `w` | `1`…`5`, `phase` = `warmup` | `measure`,
`mop` = операція у вікні виміру або `warmup`. Селектори з кількома тегами не потрібні.

- **SLO типового (крит. 3):** `http_req_duration{phase:measure}`: `p(95)<=200`,
  `p(99)<=500`; `http_req_failed{phase:measure}`: `rate<0.01` — одне рішення на все вікно
  виміру (009, п. 32); повтори показують розкид. Setup у вікно не входить.
- **Статистика повторів і операцій:** службові пороги, що завжди виконуються
  (`http_req_duration{win:N}`: `p(50)>=0`, `http_req_failed{win:N}`: `rate>=0`, так само
  для `{mop:<op>}`) — без них k6 не показує підметрики в підсумку (I);
  `summaryTrendStats: ['min', 'med', 'p(95)', 'p(99)', 'max', 'avg']`. `handleSummary`
  пише JSON у `/tmp`, оркестратор забирає його `docker cp`.
- **Код виходу:** k6 ≠ 0 на порушенні порогів (V [k6-thr]; саме 99 — I) → `npm run load` = 1;
  інструмент не відпрацював (Docker, Supabase, збірка, `/version`, k6 з іншим кодом,
  брудне дерево) → 2, «не вдалося перевірити» (checks.md); інакше 0. Без сценарію — обидва
  сценарії виконуються, код — найбільший.

### 5.4. Звіт `reports/load-<серія>-<сценарій>.txt` (крит. 2)

Рядок 1 — `# Відтворити: npm run load -- <серія> <сценарій>`; далі `# HEAD`,
`# /version`, `# Образ`, `# Стенд` (CPU хоста, ядра, версії Docker і k6, обмеження
контейнера), `# Дані` (шаблон, тривалість скидання, `count(*)`, контрольна сума),
`# Код виходу`. Таблиця повторів 1–5: запитів, rps, p50, p95, p99, помилки (%); рядки
«медіана» і «min–max» по п'яти повторах; таблиця операцій (медіана p95 і p99 за вікно);
вердикт SLO зі значеннями; для стресу — `count(*)` витрат великої поїздки після серії
(записи накопичуються, 005, п. 23). Назви без номерних префіксів: `npm run demo` видаляє
`0N-*.txt` у теці звітів (розбіжність 9).

## 6. Профіль — `npm run profile` (крит. 4; 002, п. 6; 005, п. 21)

`npm run profile -- <before|after> <typical|stress>`: той самий стенд, дані й суміш;
прогрів 30 с + **один** повтор 60 с (009, п. 28) — профіль потрібен для часток, а не розкиду.
Команда застосунку — CMD образу з доданими `--cpu-prof --cpu-prof-dir=/tmp/prof
--import /perf/probe.ts` (CMD читається з `docker image inspect`). Зупинка: спершу k6,
потім `docker stop` (SIGTERM → `app.close()` → звичайний вихід, і V8 пише профіль, I).

- **`scripts/perf/probe.ts`** (preload, лише `node:*`, код застосунку не змінюється):
  щосекунди — `performance.eventLoopUtilization()` (дельта), `monitorEventLoopDelay`
  (p50, p99, max; скидання щосекунди), `process.cpuUsage()` (дельта), `process.memoryUsage()`
  (`rss`, `heapUsed`) → JSONL у `/tmp/perf`. Початок вікна (`T0 + 30 с`) k6 друкує в лог
  (`PERF_T0 <epoch>` на першій ітерації VU 1), оркестратор ріже за ним усі ряди.
- **Час SQL (кандидат ADR 5):** знімки `pg_stat_statements` (`calls`, `total_exec_time`,
  `rows`, `where dbid = perf`) на початку й наприкінці вікна; різниця / запити вікна = мс
  SQL на запит. Розширення ввімкнене в проєктах Supabase за замовчуванням і читається з
  бази `postgres` (V [supa-pgss] для хмари; для локального CLI — U). Це час виконання на
  сервері разом з очікуванням `FOR UPDATE`; мережа й очікування з'єднання пулу — у
  залишку «очікування».
- **Розбір `.cpuprofile`** (`scripts/perf/profile-report.ts`): для кожного семпла стек іде
  від листка вгору до першого кадру, який можна приписати: `dist/modules/<m>/` → `<m>`;
  пакет `packages/<name>/` → `<name>`; `node_modules/<пряма залежність>/` → модуль, якому C6
  дозволяє її імпорт (`fastify` → `http`, `postgres` → `storage`, `jose` → `auth`; spec
  «Вибір модуля»); транзитивні пакети (`pino`, `find-my-way`) і `node:internal` —
  прозорі, тож логування йде до `context`, а маршрутизатор — до `http`. Корені без власника
  — `GC`, `program`, `compose/main`; `(idle)` — не CPU. SQL усіх файлів
  `storage/postgres/*` належить `storage` (C6: `postgres` лише там) з розбивкою «репозиторій
  поїздок / ключі ідемпотентності / транзакція» за текстом запиту (009, п. 30).

**Звіт `reports/profile-<серія>-<сценарій>.txt`:** команда, `/version`, вікно; топ-15
функцій за self-часом (функція, `dist`-файл:рядок, модуль, мс, %); таблиця модулів — CPU
мс/запит, SQL мс/запит, разом, частка від середньої латентності k6 вікна; «CPU проти
очікування» — CPU мс/запит (`cpuUsage`) проти латентності, ELU (середнє, p95 секунд), затримка
event loop (p50, p99, max); пік `rss` і `heapUsed`; p95 цього прогону з приміткою про
накладні витрати профайлера.

## 7. БД — `npm run perf:db` (крит. 5; 001; 003, п. 14)

`npm run perf:db -- <серія>` `[AI]` скидає `perf` із шаблону й складає застосунок у
процесі (`composeApp`, `STORAGE=postgres`, `DATABASE_URL=…:54322/perf`, `SUPABASE_URL` з
`supabase status`) з `onQuery(query, parameters)`. Для **типової** (медіанної за
кількістю витрат) і **великої №2** поїздки виконує через `server.inject` кожну операцію
суміші, ловить послідовність SQL кожної транзакції з параметрами й повторює її в одній
транзакції з `ROLLBACK`: кожен `select`/`insert`/`update`/`delete` — під
`EXPLAIN (ANALYZE, BUFFERS)`, тож запис виконується по-справжньому, наступні запити бачать
його стан, а дані після звіту ті самі. `BEGIN`/`COMMIT` — «утиліта, без плану»; відкладені
FK (0003) на `ROLLBACK` не перевіряються — у звіті це сказано.

**Звіт `reports/db-<серія>.txt`:** команда; `/version` застосунку в процесі (`inject`; без
`APP_VERSION` це `git rev-parse HEAD`, `system`) — має дорівнювати SHA образу серії зі
звіту `load-*`, інакше код 2 `[AI]`;
`count(*)` і `pg_total_relation_size` усіх таблиць; для кожної операції × поїздки — файл
джерела (`trips.ts`, `idempotency.ts`, `client.ts` для `set_config`), текст із `$N` і
параметрами, рядок-підсумок (вузли плану, індекс чи Seq Scan, actual rows, Execution Time)
і повний план.

## 8. Вибір модуля (крит. 6; 003, п. 11)

`reports/selection.md` (пише агент, автор рев'юїть) застосовує правило spec до цифр «до»:

1. Сценарій з найгіршою медіаною p95 (`load-before-*`).
2. У його профілі — модулі за мс/запит (CPU + SQL) з розд. 6, за спаданням.
3. «Росте з розміром поїздки»: мс/запит модуля у стресі (2 000+ витрат) ≥ **2 ×** типового
   (100–300) (009, п. 31). Обраний — перший у списку п. 2, що росте. Ніхто не росте,
   перші два в межах 10% або обрано чистий модуль без ресурсів (009, п. 34) — зупинка й
   питання автору, рішення — у spec-fix-01.

Кожне число — з посиланням на звіт і рядок. **spec-fix-01** (до першого коміту винесення):
модуль і `@splittrip/<name>`; публічний контракт (порти, `create…(deps)`, типи, помилки);
метрика боттлнеку (розд. 13) і ціль; чи змінюється доменний код під C15 (крит. 17);
уточнення крит. 18, якщо потрібне.

## 9. Стейдж (крит. 14, 15; 003, п. 16; 005, п. 22; 007, п. 27)

`npm run load -- <before|after> staging`: лише контейнер k6 у мережі Docker за
замовчуванням, ціль — `https://splittrip-staging.onrender.com`; локальний стенд (розд. 3) і
дані (розд. 4) не потрібні.

1. **Пробудження:** `GET /ready` до 200, не довше 120 с (перший запит ~22 с) → `GET
   /version`: «до» — має дорівнювати `git rev-parse origin/main`, «після» — HEAD гілки
   після `gh workflow run CI --ref feature/lab5-perf-audit` і зеленого `deploy`; інакше
   код 2.
2. **Користувач:** email з `PERF_STAGE_EMAIL`, пароль — `PERF_STAGE_PASSWORD` з env
   процесу; ні в репо, ні в звіті, ні в лозі `[AI]`. `POST /auth/signup` (201 або 409
   `email_taken`) → `POST /auth/login` у setup.
3. **Дані (009, п. 28):** setup створює 2 поїздки × 4 учасники × 100 витрат через API з
   `Idempotency-Key` — нижня межа типового, щоб не навантажувати Free; поза виміром.
4. **Вимір:** 2 VU, суміш і паузи типового, 30 с прогрів + 120 с; порогів немає.
5. **Прибирання (крит. 15):** `teardown` — `DELETE /trips/:id` кожної створеної поїздки;
   потім оркестратор окремо `GET /trips` цього користувача → `items: []` у звіт; непорожній
   — видаляє залишки й завершується з кодом 2. Користувач лишається в Auth: API видалення
   користувача немає.

Звіт `reports/staging-<серія>.txt` — формат розд. 5.4 без рядків повторів (одне вікно) +
результат прибирання.

## 10. Пакет і npm workspaces (крит. 7; 003, п. 9)

```
packages/<name>/package.json     "name": "@splittrip/<name>", "private": true, exports
packages/<name>/tsconfig.json    extends ../../tsconfig.json; rootDir src, outDir dist,
                                 declaration, noEmit: false, include src
packages/<name>/src/index.ts     єдиний вхід: порти, create…(deps), типи, помилки
packages/<name>/dist/            JS + .d.ts — не в репо (.gitignore: dist/)
```

Корінь: `"workspaces": ["packages/*"]`, `"dependencies": { "@splittrip/<name>": "0.1.0" }`
(інакше C6 `no-non-package-json` і `npm ci --omit=dev` в образі його не побачать, I).
Залежності пакета — у його `package.json`: depcruise бере найближчий (I).

**Exports — джерело за замовчуванням, `dist` за умовою (кандидат ADR 3; 009, п. 35):**

```json
"exports": { ".": {
  "@splittrip/dist": { "types": "./dist/index.d.ts", "default": "./dist/index.js" },
  "types": "./src/index.ts",
  "default": "./src/index.ts" } },
"types": "./dist/index.d.ts"
```

- **Dev, тести, скрипти, Stryker** (`node src/main.ts`, `node --test`) без прапорців беруть
  `src/index.ts`. Node не стирає типи під `node_modules` (V [node-ts]), але workspace — це
  симлінк (на Windows — junction), а ESM-резолвер іде за реальним шляхом
  `packages/<name>/src/…` (I: коментар мейнтейнера в [node-58429]). Прапорця
  `--experimental-strip-private-modules` у Node 24 немає (з v26.14, V [node-cli]).
- **Зібраний застосунок** — `node --conditions=@splittrip/dist dist/main.js`: CMD
  Dockerfile, `npm start`, `spawn` у smoke і `test-all.ts` (E2E), профіль (CMD з образу).
  Без умови зібраний застосунок в образі впаде на `ERR_MODULE_NOT_FOUND` (`src/` пакета
  туди не копіюється) — це ловить C16.
- **tsc:** `tsconfig.json` — `include` + `packages/*/src`, умова `default` → джерело, тож
  `typecheck` і ESLint не чекають збірки. `tsconfig.build.json` — `"customConditions":
  ["@splittrip/dist"]` (V [ts-cc]: лише для `node16`/`nodenext`/`bundler`, у нас
  `nodenext`) → `dist/index.d.ts` пакета. Чи приймає `tsc` `.ts` як ціль `types` в
  exports — I.
- **Збірка (C7):** `npm run build` = `tsc -p packages/<name>/tsconfig.json && tsc -p
  tsconfig.build.json` — спершу пакет, потім застосунок.
- **Dockerfile:** в обох стадіях `COPY packages/<name>/package.json packages/<name>/` до
  `npm ci` (npm ci потребує теки workspace, I); у build — ще `COPY packages/<name>/src
  packages/<name>/tsconfig.json`; у runtime — `COPY --from=build
  /app/packages/<name>/dist ./packages/<name>/dist`; CMD — з умовою.
  `.dockerignore`: `!packages/`, потім `packages/*/dist`, `packages/*/node_modules`.
- **CI:** job-и ті самі (`npm ci` лінкує workspace); змінюються лише скрипти, які вони
  викликають (розд. 12, 16).

## 11. DI (крит. 9; 003, п. 10; ADR-0016)

Правила для пакета `[AI]`:

1. `index.ts` експортує порти (лише `interface`/`type`), `<Name>Deps` і
   `create<Name>(deps): <Name>`, доменні типи й класи помилок контракту. Більше нічого.
2. Будь-який ефект — лише через `deps`: БД, час (`now`), id (`newId`), ініціатор
   (`currentUser: () => string`), логер (`log: Logger`). Пакет не читає `process.env`, не
   має синглтонів і не імпортує `context` (він у `src/`): `compose.ts` передає
   `context.currentUser` і `context.log` — той самий AsyncLocalStorage, лише явно.
3. Реалізації портів (Postgres, пам'ять) живуть у `src/`; вибір за `STORAGE` — лише в
   `compose.ts`, як зараз. Пропущену залежність ловить `tsc` (C5): без контейнера,
   реєстрації за рядками й декораторів — їх і не дасть `erasableSyntaxOnly`.

Що це означає для ймовірних кандидатів (вибирає spec-fix-01, не цей документ):

| Модуль | У пакет | `deps` від `compose.ts` | Наслідки |
|---|---|---|---|
| `storage` (Postgres-репозиторій поїздок) | завантаження й збереження агрегату, SQL | `db` — порт виконавця транзакцій і запитів (реалізація на postgres.js — у `src/`), `log`, `currentUser` | `Trip`, `TripRepository`, `SourceUnavailableError` — у `trips` (`src/`): пакет їх не бачить → структурні копії в контракті пакета або винесення моделі — рішення spec-fix-01 |
| `trips` (домен + сервіс) | model, domain, service, errors + `balances`, `money` (їх імпортує `trips`) | `repo`, `now`, `newId`, `currentUser`, `log` | `http`, `storage` імпортують типи з `@splittrip/trips`; C13/C15 — нові шляхи (розд. 15) |
| `balances` | обчислення балансів і розрахунку | ресурсів немає | `create…(deps)` для чистої функції штучний → зупинка, рішення в spec-fix-01 (009, п. 34) |
| `http` | Fastify, роути, problem+json | наявні `ServerDeps` + `runWithContext` | `fastify` — залежність пакета |
| `idempotency` | рішення виконати / повторити / 409 / 422 | `store`, `now`, `currentUser`, `hash` | `node:crypto` → порт `hash` або дозвіл у C6 |

Якщо усунення вимагатиме зберігати баланси чи не вантажити агрегат під `FOR UPDATE`, це
зміна ADR-0012, 0013 або 0018 — новий ADR, а не правка прийнятих.

## 12. Межі C6 (крит. 8)

`npm run boundaries` = `depcruise src packages --config .dependency-cruiser.cjs`;
`options.exclude` — `/dist/`. Модуль, що переїхав, зникає з `UNKNOWN_MODULE` і з
`onlyAllowed`. Нові правила `[AI]`:

| Правило | from → to | Що забороняє |
|---|---|---|
| `package-no-app` | `^packages/` → `^src/` | пакет знає застосунок |
| `package-allowlist` | `^packages/<name>/` → зовнішні (`EXTERNAL`) поза списком пакета | драйвери й адаптери — реалізації його портів (`postgres`, `fastify`, `jose` тощо) |
| `app-via-package-name` | `^src/` → `^packages/`, `dependencyTypesNot: ['aliased-workspace']` (V [depcruise]) | відносний імпорт `../packages/<name>/src/…` замість `@splittrip/<name>` |
| `package-users` | `^src/modules/(?!<дозволені>)` → `^packages/<name>/` | напрям: хто з модулів може залежати від пакета |

Глибокий імпорт `@splittrip/<name>/src/x.ts` блокують `exports` (Node, `tsc`) і наявне
`not-to-unresolvable`. `public-entry-*`, `no-circular`, `no-orphans` поширюються на
`packages/`.

**Сценарій `npm run demo` 10 «межі пакета» `[AI]`** (у тимчасовому клоні, як 06): (а)
`compose.ts` імпортує пакет відносним шляхом; (б) пакет імпортує
`src/modules/context/index.ts`; (в) пакет імпортує `postgres`; (г) `src/` імпортує
`@splittrip/<name>/src/<внутрішній>.ts`. Очікування — відмова `npm run boundaries` з
іменем кожного правила у виводі; звіт `10-package-boundaries.txt`.

## 13. Тест-захист (крит. 10, 11; 003, п. 12; 005, п. 24)

`test/api/perf-guard.test.ts` `[AI]`: на `memory` пропускається, на Postgres іде в
`npm test` (етап 5), тобто в CI job `test`, і в C12. Форма: поїздка S (5 витрат) і L (500
витрат, вставлені SQL напряму для швидкості) → та сама операція боттлнеку на кожній →
`assert.equal(metric(L), metric(S))` (або `≤ S + c` зі spec-fix-01). Часу немає.

| Метрика (обирає spec-fix-01) | Як рахувати | Межа |
|---|---|---|
| SQL-запити на операцію | наявний `onQuery` (`harness.queries`) | ловить N+1; зараз агрегат — завжди 4 запити (лаба 2, крит. 10) |
| Рядки на операцію | `pg_stat_statements.rows` у власній базі `guard_<uuid>` (як `mig_<uuid>` лаби 4) — оновлюється синхронно в кінці оператора (I), права — U | інші тест-файли йдуть паралельно, тому база своя |
| Рядки на операцію | лічильник рядків на порту `db` пакета: тест обгортає реалізацію, яку дає DI | лише якщо пакет має такий порт |

**Звіт `reports/guard.txt` (крит. 11):** `npm run perf:guard -- <sha-до>` `[AI]` →
`git worktree add <tmp> <sha-до>` (коміт перед усуненням) → `npm ci` → копія
`perf-guard.test.ts` з HEAD → прогін на `run_<id>` → має впасти **на assert** (TAP
`AssertionError`); падіння з іншої причини (імпорт, синтаксис) — код 2, «не вдалося
перевірити». Потім той самий тест на HEAD — зелений. Worktree прибирається в `finally`.

## 14. «Після», порівняння, висновки (крит. 12, 13, 16)

- **Серія «після»** — ті самі команди: `load`, `profile`, `perf:db`, `load … staging`.
- **`npm run perf:compare`** `[AI]` → `reports/before-after.txt`: для кожного сценарію —
  медіана й min–max p50/p95/p99 «до» і «після» з `coverage/perf/*/summary.json` (і SHA
  обох серій); вердикт крит. 13 — для сценарію з найгіршою p95 «до»: `max(p95 після) <
  min(p95 до)`; метрика боттлнеку «до → після» проти цілі spec-fix-01 (з `guard.txt` і
  `profile-*`). Невиконано → код 1.
- **`reports/audit.md`** — висновки: кожен «боттлнек X» → число й файл:рядок звіту (крит.
  16); що виміри спростували з гіпотези `001a` (агрегат під `FOR UPDATE`).

## 15. Мутації (крит. 17)

Якщо spec-fix-01 зачіпає `money`, `balances`, `trips/domain` чи `trips/service`:
`npm run mutation -- before` на коміті «до» (до винесення) і `-- after` на «після»;
`mutation.ts` пише в `reports/` лаби 5 (зараз — лаби 3), `mutation-analysis.md` — як у
лабі 3. Stryker створює пісочницю й симлінкує туди `node_modules`, а симлінк workspace
веде на **оригінальний** `packages/<name>` — мутанти пакета не виконувалися б (I). Тому
для конфігів, що мутують пакет, — `inPlace: true` (U: перевірити `--dryRunOnly`), шляхи
`mutate` → `packages/<name>/src/…`; `--test-coverage-include` у `test:cov` +
`packages/*/src/**/*.ts`, `THRESHOLDS` у `check-coverage.ts` — нові шляхи (C13).

## 16. Стандарти, README, ADR, DEFENSE (крит. 18–20)

**checks.md 0.7 — зараз, до вимірів (009, п. 33); зміст `[AI]`:**

- **C6** — ще й `packages/`: застосунок лише через `@splittrip/<name>`, пакет без `src/` і
  реалізацій портів; посилання на розд. 12 цього документа поруч із лабою 2.
- **C7** — збірка пакета, потім застосунку; **C16** — CMD з `--conditions`.
- **C13, C15** — модулі ті самі за назвою, файли можуть жити в `packages/*/src/`.
  Текст checks.md називає модулі, а не шляхи, тому 0.7 приймається до spec-fix-01, а
  конкретні шляхи — у конфігах.
- **C10** — + сценарій 10. Нові **C18** «Навантаження» (`npm run load`; вручну; звіт;
  ≠ 0 на порушенні SLO типового) і **C19** «Профіль» (`npm run profile`; вручну; звіт).
- Журнал змін 0.7 з причиною: spec лаби 5, крит. 1, 4, 8, 18.

**README:** рядок лаби 5 → DEFENSE; команди з розд. 17; вимоги (Docker Desktop, ~6 ГБ
диска для шаблонів, `PERF_STAGE_*` для стейджу); образ `grafana/k6` з «навіщо» (не npm, але
новий інструмент, DoD); розділ про workspace-пакет. **ADR** — розд. 21, пише оркестратор.
**DEFENSE.md** пише автор (крит. 20): §4 — `npm run load` → код і p95 зі звіту, `/version`
→ SHA з того самого звіту.

## 17. Скрипти й файли

| `npm run …` `[AI]` | Команда | Крит. |
|---|---|---|
| `load -- <серія> [сценарій]` | `node scripts/perf/load.ts` | 1–3, 12, 14, 15 |
| `profile -- <серія> <сценарій>` | `node scripts/perf/profile.ts` | 4 |
| `perf:db -- <серія>` | `node scripts/perf/db-report.ts` | 5 |
| `perf:seed` | `node scripts/perf/seed.ts` (шаблон без вимірів) | 5, 12 |
| `perf:compare` | `node scripts/perf/compare.ts` | 12, 13 |
| `perf:guard -- <sha>` | `node scripts/perf/guard-proof.ts` | 11 |
| `perf:clean` | видаляє `perf`, `perf_tpl_*`, контейнери `st-perf-*` | — |

```
scripts/perf/stand.ts            Docker: мережа, forwarder, застосунок, k6; прибирання
scripts/perf/{users,seed}.ts     користувачі Auth, генератор і шаблон (розд. 4)
scripts/perf/forward.ts          TCP 127.0.0.1:54321 → supabase_kong_splittrip:8000
scripts/perf/probe.ts            preload профілю (розд. 6)
scripts/perf/k6/*.js             сценарії k6 (розд. 5.2)
scripts/perf/*-report.ts         розбір k6, .cpuprofile, pg_stat_statements, EXPLAIN
test/api/perf-guard.test.ts      тест-захист (розд. 13)
docs/specs/lab5-perf-audit/reports/  load-*, profile-*, db-*, staging-*, selection.md,
                                 guard.txt, before-after.txt, audit.md, 10-*, mutation-*
coverage/perf/                   сирі результати — не в репо
```

Без нових npm-залежностей: `postgres`, `node:*` і Docker CLI.

## 18. Розбіжності з кодом

1. `connect()` передає в `onQuery` лише текст (`client.ts:105`), а крит. 5 потребує
   параметрів → `onQuery(query, parameters)` у `PostgresConfig` і `ComposeOptions` (наявні
   виклики сумісні) — до вимірів «до» (009, п. 29).
2. Issuer = `SUPABASE_URL` + `/auth/v1` (`auth/supabase.ts:43`): з контейнера локальний Auth
   за `127.0.0.1` не видно → forwarder (розд. 3).
3. `.dependency-cruiser.cjs` сканує лише `src`; `UNKNOWN_MODULE`, `onlyAllowed` і
   `public-entry-*` знають лише `src/modules/*`.
4. `tsconfig.build.json` (`rootDir: src`) і Dockerfile / `.dockerignore` (білий список
   `src/`, `db/`; CMD `node dist/main.js`) не знають `packages/`.
5. C3 забороняє лише кореневий `dist/` (`check-hygiene.ts:24`), ESLint ігнорує `dist/`
   лише в корені — для `packages/*/dist/` потрібні `(^|/)dist/` і `**/dist/`.
6. `test:cov` покриває лише `src/**/*.ts`; `THRESHOLDS` і `mutate` Stryker — шляхи
   `src/modules/…`; tap-runner у пісочниці (розд. 15).
7. `demo-guards.ts` і `mutation.ts` пишуть у `reports/` лаби 3 → лаба 5.
8. `run-db.ts`, `db-migrate.ts` імпортують `src/modules/storage/index.ts` напряму: якщо
   переїде `storage`, вони переходять на `@splittrip/<name>` (скрипти C6 не сканує).
9. Прибирання `demo-guards.ts` видаляє `^0[1-9][a-z]?-.*\.txt$` у теці звітів — тому звіти
   вимірів без номерних префіксів, а регулярний вираз — ще й `10`.

## 19. Ризики

- **Шум Windows:** інші процеси, енергоплан, тротлінг, пам'ять VM WSL2. `--cpus=1` —
  квота, а не прив'язка; Postgres і k6 ділять ядра хоста. Пом'якшення: 5 повторів, стенд у
  заголовку звіту, «до» і «після» — на тій самій машині підряд.
- **Закрита модель k6** (VU з паузами) недооцінює хвости, коли застосунок «стоїть»
  (coordinated omission) — прийнято в 005, п. 18.
- **Стрес росте сам:** швидший «після» встигає більше записів, і велика поїздка
  збільшується швидше — розмір у кінці серії є у звіті.
- **Профайлер** додає кілька відсотків — частки беремо з профілю, p95 — з `load`.
- **Частка SQL** вся йде до `storage` (C6; 009, п. 30) — правило схиляється до нього;
  розбивка за портами у звіті показує, чий порт зайняв час.
- **Локально `prepare: true`, на стейджі — transaction pooler і `prepare: false`**
  (`compose.ts`): ціна розбору запитів різна.
- **Чистий модуль** (`balances`) погано лягає на крит. 9 → зупинка (розд. 8, 11; 009, п. 34).
- **Диск:** шаблон ~1,5 ГБ у VHDX Docker; два шаблони на «до» і «після».
- **Стейдж:** Free 0,1 CPU і засинання, Supabase Free; цифри шумні, лише фіксуються.

## 20. Припущення до перевірки (перший сеанс)

| # | Що | Як перевірити |
|---|---|---|
| П1 | `iss` локальних токенів = `http://127.0.0.1:54321/auth/v1` | декодувати токен після `POST /auth/login` |
| П2 | імена `supabase_network_splittrip`, `supabase_db_…`, `supabase_kong_…:8000` | `docker network inspect`, `docker ps` |
| П3 | `pg_stat_statements` у локальному Supabase, `postgres` може читати й скидати | `select … from extensions.pg_stat_statements limit 1`; `pg_stat_statements_reset()` |
| П4 | Node 24 стирає типи пакета через симлінк / junction workspace | `node -e "import('@splittrip/<name>')"` на Windows і в CI |
| П5 | `tsc` з exports `types: ./src/index.ts`; `customConditions` у build | `tsc --noEmit --traceResolution` |
| П6 | depcruise позначає імпорт `@splittrip/<name>` як `aliased-workspace` | `depcruise --output-type json` |
| П7 | Stryker з `inPlace` виконує мутанти пакета | `--dryRunOnly`, потім мутант-«canary» |
| П8 | `exec.scenario.startTime`; підметрики в підсумку лише з порогами | k6 на 10-секундному сценарії |
| П9 | оцінки скидання (5–20 с) і seed (3–5 хв) | тривалість у звіті |

## 21. Кандидати в ADR (крит. 19; пише оркестратор, фаза 2.5)

1. **k6 у Docker** (004) — k6 `grafana/k6` / autocannon / Artillery / власний fetch (`001a`,
   п. 5); підрішення: JS-сценарії, один процес на сценарій з тегами вікон.
2. **Межа модуля й дизайн DI** (004) — ручні фабрики й порти (розд. 11) / awilix /
   tsyringe, Inversify (`002a`, п. 10); C6-правила пакета (розд. 12).
3. **npm workspaces** (004; див. ADR-0006, де workspaces відхилено як механізм **меж** —
   тут це механізм **пакування**, межі й далі тримає C6) — workspaces / окремий репо +
   GitHub Packages / тека в `src` (`002a`, п. 9); підрішення exports (обрано в 009, п. 35):
   джерело за замовчуванням + `@splittrip/dist` / лише `dist` зі збіркою перед dev і тестами
   (ламає Stryker) / умова джерела в кожному запуску тестів.
4. **Скидання даних** — копія шаблону / повний reseed / TRUNCATE + reseed / dump-restore
   (розд. 4.3).
5. **Джерело часу SQL** — `pg_stat_statements` / таймінги в коді через `onQuery` (зміна
   `src/`) / `log_min_duration_statement` чи `auto_explain` (I/O логів на сервері).
6. **Мережа стенду** — спільний netns + forwarder / host networking Docker Desktop
   (вмикається в налаштуваннях, U) / змінна issuer у `auth` (зміна коду) — можна злити з 1.
7. **Профайлер** (DoD: кожен інструмент) — вбудований Node (`--cpu-prof`, `perf_hooks`) /
   Clinic.js / 0x (`001a`, п. 6).
8. Після spec-fix-01, якщо знадобиться: зміна ADR-0012 / 0013 / 0018 (розд. 11).

## 22. Порядок реалізації

1. Прийняти цей документ, ADR 1–7 і checks.md 0.7 — окремими комітами, до коду.
2. `onQuery` з параметрами (розбіжність 1).
3. Інструменти вимірів (розд. 3–7, 9, 17) і `npm run mutation -- before` на коміті «до».
4. Серія «до»: `load`, `profile` ×2, `perf:db`, `load … staging` → `selection.md` →
   spec-fix-01 → прийняття автором.
5. Workspace, пакет, Dockerfile, build (C7, C16) → перенесення коду з DI (C11, C14) →
   C6-правила й сценарій 10 → шляхи C13/C15.
6. Усунення + `perf-guard.test.ts` одним комітом → `npm run perf:guard`.
7. Серія «після» з dispatch стейджу → `perf:compare` → `mutation -- after` → `audit.md`,
   README; DEFENSE — автор.

## 23. Рішення автора (009)

Питання — `008a`, п. 28–35; правило вибору й SLO зафіксовано до вимірів (003, п. 11).

- **п. 28** — параметри суміші, профілю, стейджу й даних (розд. 4.2, 5.1, 6, 9).
- **п. 29** — `onQuery(query, parameters)` у `src/` до серії «до» (розд. 7, розбіжність 1).
- **п. 30** — SQL зараховується `storage` з розбивкою за портами (розд. 6).
- **п. 31** — «росте» = ≥ 2 × типового; нічия в межах 10% чи ніхто не росте → зупинка (розд. 8).
- **п. 32** — SLO: одне рішення на все вікно виміру (розд. 5.3).
- **п. 33** — checks.md 0.7 зараз; C13/C15 називають модулі, шляхи — у конфігах (розд. 16).
- **п. 34** — чистий модуль без ресурсів → зупинка, рішення в spec-fix-01 (розд. 8, 11).
- **п. 35** — exports: `src` за замовчуванням, `dist` за умовою `@splittrip/dist` (розд. 10).

[node-ts]: https://nodejs.org/api/typescript.html
[node-cli]: https://nodejs.org/api/cli.html
[node-58429]: https://github.com/nodejs/node/issues/58429
[ts-cc]: https://www.typescriptlang.org/tsconfig/#customConditions
[depcruise]: https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md
[k6-ts]: https://grafana.com/docs/k6/latest/using-k6/javascript-typescript-compatibility-mode/
[k6-thr]: https://grafana.com/docs/k6/latest/using-k6/thresholds/
[pg-createdb]: https://www.postgresql.org/docs/17/sql-createdatabase.html
[supa-pgss]: https://supabase.com/docs/guides/database/extensions/pg_stat_statements
