# DEFENSE · Завдання 5 · Аудит продуктивності SplitTrip

[Гілка `feature/lab5-perf-audit`][branch] · [Специфікація][spec] · [Критерії кроку 2](https://github.com/fufushka/splittrip/blob/7763c81dfa566d1d5a5d5401a71135b05349f2ea/docs/specs/lab5-perf-audit/spec-fix-02.md) · [Аудит][audit] · [Звіти][reports]

## 1. Що я просив у AI

Я попросив AI знайти вузьке місце SplitTrip за типового й стресового навантаження, винести найповільніший модуль в окрему бібліотеку з типізованим DI, усунути причину затримок і повторити виміри. [Запит `004-lab5-intent.md`][intent] · [`ai/lab5/`][prompts]

## 2. Топ-3 розбіжності між вимогами й результатом AI

| № | Що розійшлося з вимогами | Мій слід | Виправлення й коміт |
| --- | --- | --- | --- |
| 1 | [Лаба 3, п. 5][lab3]. Після [`115c6b4`][fix] у [демо 09][audit13] вимкнення тесту не знижувало покриття гілок `balances` нижче 100 %. | [`ai/lab5/029`, п. 60][trace29]. Перевіряю за [звітом демо 09][coverage], що після вимкнення тесту покриття гілок `balances` падає до 95,45 % за порога 100 %, а C13 завершується з кодом 1. | [`2214cfa`][demo] повернув окремий `return`. C13 знову виявляє пропуск. |
| 2 | [Критерії 12–13][clockcrit]. Похибку годинника вважали сталою. Після перезапуску Docker вона [змінилася][audit10] з +9,7 % до +2,5 %. | [`ai/lab5/027`, п. 57][trace27] — обрав контрольний прогін на одному годиннику. | [`ecf8bb0`][control] — [повтор обох серій][clock]. Найгірший p95 після змін (809,7 мс) нижчий за найкращий до них (859,0 мс). |
| 3 | [Критерій 14][stagecrit]. На staging [210 запитів підготовки][audit5] перевищили ліміт у 10 хв. Код виходу 2. | [`ai/lab5/012`][trace12] — просив запустити агентів паралельно. У [звіті повторного прогону][stage] перевіряю, що після підготовки k6 пройшов 120-секундне вікно вимірювання й завершився з кодом 0. | [`fa5ea8a`][setup] — запити парами через `http.batch`, ліміт 25 хв. |

## 3. Ключове рішення

[Профіль][profile] показав, що репозиторій поїздок займав 99,9 % часу виконання SQL у `storage`. Тому його [винесено][extract] в `@splittrip/trip-store`. Фабрика `createTripStore` отримує `db`, `log` і `currentUser` з [`compose.ts`][compose]. Драйвер PostgreSQL залишається в застосунку ([ADR-0034][adr34]).

Для витрат і переказів збережено `FOR UPDATE` без читання історії. Для балансів і взаєморозрахунків PostgreSQL підсумовує дані за учасниками через `GROUP BY` ([ADR-0035][adr35]).

## 4. Перевірка

У середовищі з Node.js 24 і Docker перед кожною серією виконати `git checkout <SHA>`, `npm ci` та `npm run db:start`. SHA звірити з відповіддю `/version`.

| `/version` | Навантаження | Профілювання | Код · p95 типового |
| --- | --- | --- | --- |
| [`16537a4`][before] | `npm run load -- before` | `npm run profile -- before stress` | [0 · 42,0 мс][slo1] |
| [`df78b11`][after] | `npm run load -- after` | `npm run profile -- after stress` | [0 · 18,1 мс][slo2] |

**`npm run load -- after` → [код виходу 0][slo2].** За весь типовий сценарій p95 = 18,1 мс, p99 = 42,6 мс, помилок 0 %. SLO виконано. У таблиці — [медіани п’яти повторів][compare] по 60 с до й після змін.

| Сценарій k6 | p50, мс | p95, мс | p99, мс | Помилки, % |
| --- | ---: | ---: | ---: | ---: |
| Типовий · 50 VU, паузи 1–3 с | 19,7 → 5,8 | 41,1 → 16,1 | 60,5 → 22,8 | 0 → 0 |
| Стресовий · 5 VU, одна поїздка | 415,7 → 40,9 | 835,4 → 629,7 | 5 095,8 → 781,8 | 0,29 → 0 |

**`npm run perf:compare` → [код виходу 0][verdict].** На `df78b11` з обома серіями в `coverage/perf/` критерій 13 виконано. У стресовому тесті максимальний p95 після змін нижчий за мінімальний до змін (709,5 < 739,8 мс). Кількість рядків SQL на запит зменшилася з 16 807,8 до 5 073,9 за ліміту 8 400.

### Крок 2. Пагінація витрат у `GET /trips/:id`

Після першої оптимізації [p95 `GET /trips/:id` у стресі][remaining] зріс із 588,7 до
774,5 мс. Маршрут усе ще читав усю історію витрат. Для другого кроку я обрав пагінацію
витрат із типовою сторінкою 20 записів. У
[`039`](https://github.com/fufushka/splittrip/blob/7763c81dfa566d1d5a5d5401a71135b05349f2ea/ai/lab5/039-get-trip-fix-criteria.md) я зафіксував дві умови: однакова
кількість рядків із БД для малої та великої поїздок за того самого `limit` і зниження p95
маршруту в стресі щонайменше вдвічі.

Окремі серії `before2` ([`693e3bc`][before2]) і `after2` ([`7ac0a35`][after2]) знято
поспіль на одному Mac з емуляцією x86. Для звірки використовую
`npm run perf:compare -- 2`. Команда завершилася з кодом 0, а p95 маршруту знизився з
597,2 до 51,2 мс за цілі ≤ 298,6 мс. У тесті-захисті на PostgreSQL для поїздок із 5 та
500 витратами до зміни було 21 і 1 506 рядків. Після зміни кількість рядків за `limit=3`
однакова, тест пройшов. [Звіт порівняння](https://github.com/fufushka/splittrip/blob/7763c81dfa566d1d5a5d5401a71135b05349f2ea/docs/specs/lab5-perf-audit/reports/before-after2.txt) ·
[Тест-захист](https://github.com/fufushka/splittrip/blob/7763c81dfa566d1d5a5d5401a71135b05349f2ea/docs/specs/lab5-perf-audit/reports/guard2.txt)

У чистій копії спочатку знімаю обидві серії в одній робочій теці, щоб зберегти результати
в `coverage/perf/`. На [`693e3bc`][before2] запускаю `npm run load -- before2 stress`, а потім
на [`7ac0a35`][after2] — `npm run load -- after2 stress`. На `7ac0a35` запускаю
`npm run perf:guard -- 693e3bc 2`. Він перевіряє, що тест-захист падає на старому коді
та проходить після виправлення. Після цього `npm run perf:compare -- 2` читає результати
обох серій і звіт тесту-захисту.

## 5. Слід рев’ю

Початковий DEFENSE пройшов рев’ю у сесії Claude Code. Відповіді агента тоді не зберегли
в репозиторії, а станом на 15 грудня 2026 року та сесія мені недоступна.
[Пояснення до рев’ю](https://github.com/fufushka/splittrip/blob/7763c81dfa566d1d5a5d5401a71135b05349f2ea/ai/lab5/031a-ai-defense-review-not-saved.md)

[branch]: https://github.com/fufushka/splittrip/tree/feature/lab5-perf-audit
[spec]: https://github.com/fufushka/splittrip/blob/7763c81dfa566d1d5a5d5401a71135b05349f2ea/docs/specs/lab5-perf-audit/spec.md
[audit]: https://github.com/fufushka/splittrip/blob/7763c81dfa566d1d5a5d5401a71135b05349f2ea/docs/specs/lab5-perf-audit/reports/audit.md
[reports]: https://github.com/fufushka/splittrip/tree/7763c81dfa566d1d5a5d5401a71135b05349f2ea/docs/specs/lab5-perf-audit/reports
[intent]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/ai/lab5/004-lab5-intent.md
[prompts]: https://github.com/fufushka/splittrip/tree/444dc5e764996617ae867077e3a57dd97f353b52/ai/lab5
[lab3]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/docs/specs/lab3-testing/spec.md?plain=1#L39
[fix]: https://github.com/fufushka/splittrip/commit/115c6b472a0acbcdd0c4bc36bba0b112a3214e1e
[audit13]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/docs/specs/lab5-perf-audit/reports/audit.md?plain=1#L337-L342
[trace29]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/ai/lab5/029-verification-followup.md?plain=1#L2
[demo]: https://github.com/fufushka/splittrip/commit/2214cfaeb97b65a94be847eb18ec84dbaac31f97
[coverage]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/docs/specs/lab5-perf-audit/reports/09-coverage-threshold-rejected.txt#L499-L509
[clockcrit]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/docs/specs/lab5-perf-audit/spec.md?plain=1#L67-L70
[audit10]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/docs/specs/lab5-perf-audit/reports/audit.md?plain=1#L327-L331
[trace27]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/ai/lab5/027-clock-control-run.md?plain=1#L1
[control]: https://github.com/fufushka/splittrip/commit/ecf8bb01a7bab291c48394be7207dac45250e811
[clock]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/docs/specs/lab5-perf-audit/reports/control-clock.txt#L38-L41
[stagecrit]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/docs/specs/lab5-perf-audit/spec.md?plain=1#L71-L72
[audit5]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/docs/specs/lab5-perf-audit/reports/audit.md?plain=1#L302-L308
[trace12]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/ai/lab5/012-go-parallel-implementation.md?plain=1#L1
[setup]: https://github.com/fufushka/splittrip/commit/fa5ea8a375bf110bf1ad261a7fd8ee7d68524ced
[stage]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/docs/specs/lab5-perf-audit/reports/staging-before.txt#L7-L14
[profile]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/docs/specs/lab5-perf-audit/reports/selection.md?plain=1#L24-L85
[extract]: https://github.com/fufushka/splittrip/commit/b66f9007d54733568dd0b9db95f5009a737a537b
[compose]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/src/compose.ts#L127-L139
[adr34]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/docs/adr/0034-trip-store-package-and-db-port.md
[adr35]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/docs/adr/0035-writes-and-balances-without-full-aggregate.md
[before]: https://github.com/fufushka/splittrip/commit/16537a419d5c11ce3b9ab569a472fac53194d409
[slo1]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/docs/specs/lab5-perf-audit/reports/load-before-typical.txt#L7-L34
[after]: https://github.com/fufushka/splittrip/commit/df78b11b0f47114ab6976e6be03a63d83fb8547f
[slo2]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/docs/specs/lab5-perf-audit/reports/load-after-typical.txt#L7-L34
[compare]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/docs/specs/lab5-perf-audit/reports/before-after.txt#L8-L34
[verdict]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/docs/specs/lab5-perf-audit/reports/before-after.txt#L1-L34
[remaining]: https://github.com/fufushka/splittrip/blob/444dc5e764996617ae867077e3a57dd97f353b52/docs/specs/lab5-perf-audit/reports/load-after-stress.txt#L22-L28
[before2]: https://github.com/fufushka/splittrip/commit/693e3bc2860effaf5f4651d4f0be92b45d9d7b1e
[after2]: https://github.com/fufushka/splittrip/commit/7ac0a358c97874ee6a41712120578a1323e505a2
