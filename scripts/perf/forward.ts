/**
 * Forwarder стенду навантаження (architecture.md лаби 5, розд. 3; ADR-0030). Працює в
 * контейнері `st-perf-net` (образ застосунку, `node /perf/forward.ts`, лише `node:*`): слухає
 * `127.0.0.1:54321` і пересилає TCP на Kong локального Supabase. Застосунок у тому самому
 * netns бачить Auth за адресою, з якої локальні токени отримують `iss`, — без зміни коду.
 */
import { connect, createServer } from 'node:net';

const LISTEN_HOST = '127.0.0.1';
const LISTEN_PORT = 54321;
const TARGET_HOST = 'supabase_kong_splittrip';
const TARGET_PORT = 8000;

const server = createServer((client) => {
  const upstream = connect(TARGET_PORT, TARGET_HOST);
  client.pipe(upstream).pipe(client);
  // Помилка одного з'єднання закриває лише його пару сокетів, а не процес.
  const close = (): void => {
    client.destroy();
    upstream.destroy();
  };
  client.on('error', close);
  upstream.on('error', close);
});

server.listen(LISTEN_PORT, LISTEN_HOST, () => {
  console.log(
    `forward: ${LISTEN_HOST}:${String(LISTEN_PORT)} -> ${TARGET_HOST}:${String(TARGET_PORT)}`,
  );
});

// Node як PID 1 не має типової реакції на SIGTERM: без обробника `docker stop` чекав би тайм-аут.
process.once('SIGTERM', () => {
  server.close();
  process.exit(0);
});
