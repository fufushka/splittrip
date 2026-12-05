# spec-fix-01: Лаба 4 — демо-PR лишається відкритим

Статус: запропоновано. Промпт автора — `ai/lab4/028`; питання AI —
[`028a`](../../../ai/lab4/) (п. 38), відповідь автора — `029`; п. 4 — пропозиція AI до
звіту 14, автор приймає в `030`; `[AI]` — пропозиція AI без явної відповіді автора.

## Що і навіщо

Доповнює [spec.md](spec.md), крит. 23, і [architecture.md](architecture.md), розд. 10.
Автор хоче лишити червоний демо-PR із підписом, що він демонстраційний (`028`): закритий
PR губиться серед закритих, а відкритий червоний PR у стані `BLOCKED` показує рев'юеру, що
ruleset справді не пускає мердж. Ще одне уточнення — команда перевірки env образу
(п. 4): команда з architecture.md не працює на Docker Desktop 28 (звіт 14).

## Уточнення

1. **До крит. 23 (029, п. 38).** Після сценарію 7 PR із гілки `demo/lab4-ci-audit` не
   закривається: лишається відкритим, червоним на `commits` і `BLOCKED`. Заголовок —
   «[DEMO] Аудит CI лаби 4 — не мерджити», мітка `demo`; в описі — що це демонстрація
   відмов, таблиця сценаріїв і прогони CI `[AI]`.
2. **До architecture.md, розд. 10.** Замість «Сценарій 7 закінчується `gh pr close`, а
   `gh pr view --json state,mergedAt` показує `CLOSED` і `null`» — звіт сценарію 7:
   `gh pr view <PR> --json state,mergedAt,mergeStateStatus,labels` → `OPEN`, `null`,
   `BLOCKED`, `demo`.
3. **Стандарт.** commits.md 0.4: PR гілки `demo/labN-<slug>` лишається відкритим із міткою
   `demo` і заголовком `[DEMO] …` і не мерджиться.
4. **До architecture.md, розд. 12, звіт 14 (крит. 14).** Env образу перевіряє
   `docker buildx imagetools inspect <образ> --format '{{json .Image.Config.Env}}'`
   замість `docker image inspect … --format '{{json .Config.Env}}'`: на Docker Desktop
   28 (containerd image store) локальний inspect образу linux/amd64 віддає `Config: null`.

## Критерії прийняття

Замість крит. 23 spec:

23. **Демо-PR** (003, п. 8; 007, п. 21; 029, п. 38): кожен job, крім `commits`, —
    порушення → червоний і `BLOCKED` → revert → зелений; останнім `commits` — червоний і
    `BLOCKED` без revert; PR лишається відкритим із міткою `demo` і заголовком
    `[DEMO] …`, не змерджений; звіт: `gh run view --log-failed`, `gh pr view` `[AI]`.
