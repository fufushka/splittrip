---
status: запропоновано
date: 2026-12-15
decision-makers: Dima Pustolyakov
---

# 0033. Винесений модуль — пакет npm workspaces; exports: `src` за замовчуванням, `dist` за умовою

## Контекст і проблема

Найвразливіший за вимірами модуль виноситься в окрему бібліотеку з типізованим публічним
контрактом (`.d.ts`) і DI (spec лаби 5, крит. 7–9). Який модуль — вирішить spec-fix-01, але
спосіб пакування потрібен заздалегідь. Код уже на TypeScript і запускається через type
stripping Node 24 (`node src/main.ts`, `node --test`, Stryker), а Node не стирає типи у
файлах під `node_modules`. ADR-0006 відхилив workspaces як механізм **меж** модулів; тут
workspaces — механізм **пакування**, межі й далі перевіряє C6 (`npm run boundaries`).

## Чинники рішення

- Окремий `package.json` з `exports` і `types`, збірка `dist/` з `.d.ts` (крит. 7).
- Один PR і той самий CI; ruleset `main` не змінюється.
- Dev, тести, typecheck і Stryker — без попередньої збірки й без прапорців.
- Образ застосунку бере зібраний `dist/`.

## Розглянуті варіанти

- npm workspaces у цьому репо (`packages/<name>/`, `@splittrip/<name>`)
- Окремий репозиторій + GitHub Packages
- Тека в `src` без `package.json`

Підрішення exports: `src` за замовчуванням + `dist` за умовою `@splittrip/dist`; `dist` за
замовчуванням; умова джерела в кожному запуску тестів.

## Рішення

Обрано **npm workspaces у цьому репо** (`ai/lab5/003`, п. 9) з exports: умова
`@splittrip/dist` → `dist/index.js` і `dist/index.d.ts`, за замовчуванням → `src/index.ts`
(`ai/lab5/009`, п. 35). Зібраний застосунок запускається з
`node --conditions=@splittrip/dist dist/main.js`: CMD Dockerfile, `npm start`, smoke, E2E.
`npm run build` збирає спершу пакет, потім застосунок (`tsconfig.build.json` з
`customConditions`). Корінь має `"workspaces": ["packages/*"]` і пакет у `dependencies`
(architecture.md лаби 5, розд. 10).

### Наслідки

- Добре: контракт пакета — `.d.ts` зі збірки; застосунок імпортує лише `@splittrip/<name>`.
- Добре: dev і тести працюють на джерелі пакета, як і на решті коду.
- Погано: кожен запуск зібраного застосунку мусить мати `--conditions=@splittrip/dist`;
  забута умова в образі → `ERR_MODULE_NOT_FOUND` (ловлять C8 і C16).
- Погано: type stripping через симлінк (на Windows — junction) workspace спирається на
  реальний шлях поза `node_modules` — припущення П4; Stryker у пісочниці бачив би
  оригінальний пакет — потрібен `inPlace` (П7).
- Погано: змінюються Dockerfile, `.dockerignore`, `tsconfig.build.json`, C3/ESLint для
  `packages/*/dist`, конфіг depcruise.

### Підтвердження

`npm run build` → `packages/<name>/dist/index.d.ts` (C7); CI job `image` — контейнер з
умовою віддає `/health` і `/version` (C16); `npm run smoke` (C8); `npm run boundaries` —
застосунок лише через `@splittrip/<name>` (C6, крит. 8).

## Плюси й мінуси варіантів

### npm workspaces у цьому репо

- Добре: справжній пакет із `exports` без публікації; один CI; `npm ci` лінкує сам.
- Погано: умова `--conditions` і зміни збірки й образу.

### Окремий репозиторій + GitHub Packages

- Добре: справжня публікація з версіями.
- Погано: ще один CI, токени для `npm ci` у Docker і CI, два PR на здачу.

### Тека в `src` без `package.json`

- Добре: нуль змін збірки.
- Погано: це не бібліотека — немає окремого контракту й збірки; по суті вже є
  (`src/modules/*`).

### Exports: `dist` за замовчуванням

- Добре: як опублікований пакет.
- Погано: збірка пакета перед dev і кожним тестом; Stryker мутував би `src`, а тести
  виконували б `dist`.

### Exports: умова джерела в кожному запуску тестів

- Добре: образ без прапорця.
- Погано: прапорець у кожному `node --test`, `dev`, скрипті й конфігу Stryker — легко
  забути, а помилка тихо бере старий `dist`.

## Додаткова інформація

Промпти: `ai/lab5/002a` (п. 9), `003` (п. 9), `009` (п. 35), `010`. Архітектура лаби 5,
розд. 10, 12, 15. Пов'язані: ADR-0001 (TypeScript на Node 24), ADR-0006 (межі —
dependency-cruiser), ADR-0016 (composition root), ADR-0022 (Stryker).
