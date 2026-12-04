# Стандарт: перелік перевірок

Версія: 0.6 · Статус: запропоновано

Інструменти для кожної перевірки обираються в ADR після вибору стеку; тут зафіксовано,
**що** перевіряється, **коли** і **що блокується**. Точка запуску — `npm run …` (ADR-0014).
Виняток — C16: їй потрібен Docker, тож вона є лише в CI (`ai/lab4/009`, п. 30).
«CI `<job>`» у колонці «Коли» — job workflow CI (розділ «CI»).

| ID | Перевірка | Що перевіряється | Як запустити | Коли | Блокує |
|---|---|---|---|---|---|
| C1 | Формат | Код і конфіги відповідають форматеру (без змін після його запуску) | `npm run format:check` (виправити: `npm run format`) | pre-commit, `npm run check`, CI `style` | коміт, мердж |
| C2 | Лінт | Правила лінтера, 0 помилок | `npm run lint` | pre-commit, `npm run check`, CI `lint` | коміт, мердж |
| C3 | Чистота репо | Немає заборонених файлів і секретів; файли без розширення — лише зі списку ([repository.md](repository.md)) | `npm run hygiene` | pre-commit, `npm run check`, CI `style` | коміт, мердж |
| C4 | Повідомлення коміту | Формат за [commits.md](commits.md); якщо є трейлер `AI-Prompt`, файл промпту існує; у CI — кожен коміт PR чи push у `main` | автоматично (`npm run commit-msg -- <файл>`) | commit-msg, CI `commits` | коміт, мердж |
| C5 | Статичний аналіз | Типи / статичний аналіз, 0 помилок | `npm run typecheck` | pre-push, `npm run check`, CI `build` | пуш, мердж |
| C6 | Межі модулів | Імпорт лише через публічну точку входу; немає циклів і заборонених напрямів ([architecture.md](../docs/specs/lab2-api-db/architecture.md), розд. 2) | `npm run boundaries` | pre-push, `npm run check`, CI `build` | пуш, мердж |
| C7 | Збірка | Проєкт збирається без помилок | `npm run build` | pre-push, `npm run check`, CI `build` | пуш, мердж |
| C8 | Smoke | Старт, `GET /health`, `GET /version` за spec-fix-01 п. 1 | `npm run smoke` | pre-push, `npm run check`, CI `build` | пуш, мердж |
| C9 | Слід ШІ | Список комітів для кожного промпту в `ai/` | `npm run ai-trace` | вручну, перед здачею | — (звіт) |
| C10 | Демонстрація відмов | Кожна з C1–C8, C11 і C13 справді валиться на порушенні; чистий клон проходить `npm run check` | `npm run demo` | вручну, після зміни перевірок і перед здачею | — (звіти в `reports/`) |
| C11 | API на статиці | Кожен рядок contract.md (успіх і помилки) на `STORAGE=memory` | `npm run test:api` | pre-push, `npm run check`, CI `test` | пуш, мердж |
| C12 | API на БД | Той самий набір на `STORAGE=postgres` в окремій базі `run_<id>` (потрібен Docker) | `npm run test:api:db` | вручну, перед здачею | — (звіт) |
| C13 | Покриття | Гілки ≥ 90% на кожному з `money`, `balances`, `trips/domain`, `trips/service`, `idempotency` і 100% на `balances` (за `BRF`/`BRH` вбудованого покриття Node, ADR-0023) на unit + API на `memory` | `npm run coverage` | pre-push, `npm run check`, CI `test` | пуш, мердж |
| C14 | Повний прогін | Docker → Supabase → `run_<id>` → unit → інтеграційні → E2E → пороги C13 на unit + інтеграційних; база й застосунок прибираються й після падіння (ADR-0024; потрібен Docker, у CI — Supabase у Docker на раннері) | `npm test` (звіт: `npm test -- --report`) | CI `test` | мердж |
| C15 | Мутації | Stryker на `money`, `balances`, `trips/domain`, `trips/service` проти unit + API на `memory`; `break` 100% на `balances` (ADR-0022) | `npm run mutation -- before\|after` | вручну, перед здачею | — (звіти) |
| C16 | Образ | `docker build` образу з `APP_VERSION` = SHA коміту; контейнер на `STORAGE=memory` віддає `GET /health` 200 і `GET /version` = SHA ([architecture.md](../docs/specs/lab4-ci-cd/architecture.md) лаби 4, розд. 5.1; потрібен Docker) | CI job `image` | CI `image` | мердж |
| C17 | Міграції | squawk без порушень на міграціях структури з `0004`, `db/data` і `db/indexes` ([migrations.md](migrations.md)); squawk не запустився чи немає `db/migrations` → «не вдалося перевірити» | `npm run lint:migrations` | pre-commit, `npm run check`, CI `migrations` | коміт, мердж |

## Загальні цілі

- `npm ci` — встановлює залежності й підключає hook-и (скрипт `prepare`), без ручних кроків.
- `npm run check` — C1, C2, C17, C3, C5–C8, C11 і C13 одна за одною (C17 — одразу після
  `lint`); зупиняється на першій помилці з ненульовим кодом виходу (крит. 5).
- `npm test` — усі рівні тестів однією командою (C14); `npm run mutation` — мутації (C15).

## CI

- Workflow CI — [`.github/workflows/ci.yml`](../.github/workflows/ci.yml). На PR у `main`,
  push у `main` і `workflow_dispatch` (`ai/lab4/007`, п. 22) паралельно йдуть сім jobs:
  `style` (C1, C3), `lint` (C2), `build` (C5–C8), `test` (C11, C13, C14), `commits` (C4),
  `image` (C16), `migrations` (C17); кожен — окремий статус у PR (`ai/lab4/003`, п. 6).
- Кроки jobs — ті самі `npm run …`, що в `npm run check` і hook-ах: кожну перевірку з них
  виконує рівно один job (spec лаби 4, крит. 2). C16 у check і hook-ах немає.
- Усі сім jobs — обов'язкові перевірки ruleset `main` ([commits.md](commits.md)), тож
  червоний job блокує мердж. Job `deploy` (CD на стейдж) — не перевірка й не обов'язковий.

## Правила

- Hook-и й CI лише викликають `npm run …`, щоб локальний запуск, hook і CI давали
  однаковий результат (виняток — C16).
- Обхід hook-ів (`--no-verify`) заборонено; якщо перевірка хибна, її виправляють зміною
  стандарту або конфігу окремим комітом.
- **Перевірка, що не може впасти, не рахується.** Для кожної з C1–C8, C11 і C13 у
  `npm run demo` є сценарій, де вона відхиляє порушення; відмови C16, C17 і блокування
  мерджу червоним job-ом доводить демо-PR лаби 4 (architecture лаби 4, розд. 10; звіти
  `reports/23-demo-*`). Без такого сценарію перевірку не вважають готовою.
- **Помилка інструмента = провал.** Скрипт перевірки розрізняє «порушень немає» і «не
  вдалося перевірити»; друге завершується ненульовим кодом, а не «чисто».
- Звіт перевірки — реальний вивід команди в `docs/specs/labN-<slug>/reports/<ID>-<назва>.txt`
  з першим рядком-командою, що його відтворює.

## Журнал змін

- 0.1 — перша чернетка.
- 0.2 — C10 і правила «перевірка, що не може впасти, не рахується», «помилка інструмента =
  провал». Причина: перевірка секретів у C3 мовчки проходила (audit.md, розбіжність 2).
- 0.3 — `npm run` замість `make` (ADR-0014); C11, C12 — API-тести на статиці й на БД; C6
  посилається на архітектуру лаби 2. Причина: spec лаби 2, крит. 1, 2, 13.
- 0.4 — колонка «Коли»: `npm run check` замість `make check`, пропущене в 0.3. Причина:
  незалежний аудит (`ai/lab2/012`).
- 0.5 — C13 (покриття на файл, у check і pre-push), C14 (`npm test`), C15 (мутації); C10
  включає C13. Причина: spec лаби 3, крит. 3–5, 19 (`ai/lab3/007`, `010`, `012`).
- 0.6 — розділ «CI»; C1–C8, C11, C13: «Коли» — ще й CI job, «Блокує» — ще й мердж; C14 —
  у CI `test` замість «вручну», блокує мердж; нові C16 «Образ» (CI `image`) і C17
  «Міграції» (squawk; pre-commit, check, CI `migrations`); відмови C16, C17 доводить
  демо-PR. Причина: spec лаби 4, крит. 1, 2, 5, 23, 24 (`ai/lab4/003`, п. 3, 6, 8; `004`,
  п. 11, 14; `007`, п. 20–22; `009`, п. 25, 30). ID і назви C16, C17 — [AI].
