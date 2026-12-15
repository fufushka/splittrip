Вихід ШІ, не промпт автора — уточнення після пушу (ai-workflow 0.5): опис варіанта 61 у `028a`
помилково казав, що push гілки запускає CI; `ci.yml` запускає CI лише на push у `main`, PR у `main`
і `workflow_dispatch`. Поставлено інтерактивно (діалог Claude Code). Відповідь автора — промпт
`030`. Перенесено дослівно; `(Recommended)` — рекомендація ШІ.

---

## 62. CI на HEAD

Для CI на HEAD dec457a є два шляхи. Dispatch цієї гілки запускає й deploy, і на стейджі замість
ecf8bb0 стане dec457a (код відрізняється лише комітом 2214cfa). Або CI запуститься сам, коли ти
відкриєш PR у main (без deploy). Як робимо?

- **Зачекати PR, CI пройде там (Recommended)** — Зараз нічого не запускаю, стейдж лишається на
  ecf8bb0, з яким знято staging-after.txt. Локально check, test:api:db і npm test на HEAD уже
  зелені (verification-agent). CI відбудеться, коли ти відкриєш PR.
- **Dispatch зараз, з deploy на стейдж** — gh workflow run CI --ref feature/lab5-perf-audit і gh
  run watch. Стейдж перейде на dec457a, і /version більше не збігатиметься з рядком HEAD у
  staging-after.txt. На сам звіт це не впливає.
