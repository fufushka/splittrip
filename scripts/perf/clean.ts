/**
 * `npm run perf:clean` — прибирання лаби 5 (architecture.md, розд. 17): контейнери `st-perf-*`
 * і бази `perf`, `perf_tpl_*` (видаляє `dropPerfDatabases` з `db.ts`). Код 2 — щось не
 * вдалося прибрати.
 */
import { dropPerfDatabases } from './db.ts';
import { reason, removeStand } from './stand.ts';

let code = 0;
try {
  const removed = await removeStand();
  console.log(
    removed.length === 0 ? 'контейнерів st-perf-* немає' : `контейнери: ${removed.join(', ')}`,
  );
} catch (error) {
  console.error(`perf:clean: контейнери — ${reason(error)}`);
  code = 2;
}
try {
  const dropped = await dropPerfDatabases();
  console.log(dropped.length === 0 ? 'баз perf немає' : `бази: ${dropped.join(', ')}`);
} catch (error) {
  console.error(`perf:clean: бази — ${reason(error)}`);
  code = 2;
}
process.exitCode = code;
