# DEFENSE — Завдання 4: CI/CD

Гілка `feature/lab4-ci-cd`, HEAD `670ae95` · стейдж: https://splittrip-staging.onrender.com · звіти: `reports/`

**1. Що я просив у AI.** Побудувати CI/CD для SplitTrip: перевірки як окремі jobs у GitHub Actions, образ у GHCR, деплой на staging (Render) через deploy hook із міграціями на старті та `/version` → SHA, а `main` — під ruleset без обходу. Промпти: `ai/lab4/` (запит — `006-lab4-intent.md`, spec — «Що і навіщо»).

**2. Топ-3 розбіжності, які я знайшов і виправив** (spec ↔ вихід AI):

| # | Що було не так (проти якого пункту spec) | Мій слід (промпт / фідбек / дод. spec) | Виправлення (коміт) |
| - | ---------------------------------------- | -------------------------------------- | ------------------- |
| 1 | Тест `lock_timeout` міряв тривалість годинником хоста: на Windows + Docker у VM 3 с сервера виходили як 2,9 с, і межа «≥ 3 с» падала. Пункт: architecture, розд. 9 — 55P03 за ≥ 3 і < 10 с | `ai/lab4/015` — моє рішення «пуш лише після зеленої верифікації»; проблему знайшов агент верифікації | `87ea426` — тривалість міряє `clock_timestamp()` сервера БД (`test/api/startup-migrations.test.ts:145–153`); межа та сама |
| 2 | Тест крит. 22 мав жорстко зашите очікування «applied 3» | `ai/lab4/015` | `87ea426` |
| 3 | Перевірка env образу з architecture, розд. 12 через `docker image inspect` не працює на Docker Desktop 28 (containerd image store): для linux/amd64 → `Config: null` | звіт 14 | `spec-fix-01`, п. 4: `docker buildx imagetools inspect … --format '{{json .Image.Config.Env}}'` (в образі лише `HOST` і `APP_VERSION=11d98c1…`; у secrets лише `RENDER_DEPLOY_HOOK_URL`) · `390686b` (п. 4), прийнято в `670ae95` |

**Відкрито** (поза топ-3, бо не закрито комітом): неправильний ключ Supabase на стейджі → `POST /auth/signup` 400 `auth_rejected` («…відхилив реєстрацію: 401»). Адаптер Auth лаби 2 (`src/modules/auth/supabase.ts:111`) перетворює будь-яку 4xx, крім `user_already_exists`, на `AuthRejectedError` (400), а 5xx і 429 — на 503. Але 401 через ключ — помилка конфігурації сервера, як «Confirm email» (рядки 100–105), що вже дає 500. Стейдж полагоджено ключем і передеплоєм (`ai/lab4/019–022`); код — окремою гілкою `fix/lab2-…` (commits.md).

**Також:** GHCR-пакет став public із першої публікації (`87ea426…`, 2026-12-04T23:31:33Z) — успадкував видимість публічного репо, тож окремий крок з architecture, розд. 5.3, п. 3 не знадобився (звіт 09).

**3. Ключове рішення:** міграції схеми — на старті сервісу, міграції даних та індекси — фоновими кроками (`adr/0028-…`). Чому: кожен новий образ сам доводить схему до свого стану, довгі операції не тримають старт, а `lock_timeout` не дає старту зависнути на чужому блокуванні — міграція падає з 55P03 за 3–10 с. Інші ADR: 0025 staging Render + GHCR · 0026 окремі jobs GitHub Actions · 0027 ruleset `main` без обходу · 0029 squawk для міграцій; усі прийняті в `301fb39`.

**4. Перевірка:** відтворюваний прогін із зафіксованою версією (час — UTC).

- **Перевірки** (звіт 01; DoD 0.4): `npm run check` → CI на PR #4, run 47446360356, 7 jobs зелені.
- **Pipeline** (звіт 11): run 47450197797 (dispatch, HEAD `11d98c1`) → 7 jobs (commits, test, build, migrations, lint, image, style) → deploy, усе success. Від hook (23:55:57) до `/version` = SHA і `/ready` 200 — 21 с.
- **Без простою** (звіт 13): опитування кожні 5 с, усі відповіді 200; `/version` перемкнувся `87ea426` → `11d98c1` о 23:56:18 без проміжку.
- **Перший деплой** (звіт 12, вручну, 2026-12-04T23:40:39Z): `/version` → `87ea426db8f548b8dc2f5c3d340d9039d94700b1`; `/ready`, `/health` → 200. Перед ним перший dispatch 47446912354 (`87ea426`): push у GHCR пройшов, hook упав, бо секрету ще не було (звіт 09).
- **Відтворити:** `curl -s https://splittrip-staging.onrender.com/version` → SHA задеплоєного коміту (у звітах — `11d98c1…`); `/ready`, `/health` → 200.
- **Демо-PR** (звіти 23-demo-01…07; крит. 23, spec-fix-01): [#5](https://github.com/fufushka/splittrip/pull/5) «[DEMO] Аудит CI лаби 4 — не мерджити», мітка `demo`, гілка `demo/lab4-ci-audit`. `style`, `lint`, `build`, `test`, `image`, `migrations`: порушення → червоний рівно цей job і `BLOCKED` → revert → 7 jobs зелені і `CLEAN` (runs 47453397454…47456264846). Останнім `commits` («update readme», run 47456521144) — червоний без revert: PR відкритий, `BLOCKED`, `mergedAt: null`. У сценарії 6 (`0004` у `db/migrations`) job `test` лишився зеленим — підтвердження рядка 2.
