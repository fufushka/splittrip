/**
 * Seed — демо-дані стейджу (spec лаби 4, крит. 17; architecture.md лаби 4, розд. 7.3). Лише з
 * `SEED_OWNER_ID`: файли `<dir>/*.sql` за іменем в одній транзакції; власника SQL читає з
 * `current_setting('splittrip.seed_owner_id')::uuid`. Seed іде на кожному старті й не
 * обліковується (009, п. 27): повтор безпечний, бо файли ідемпотентні.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { log } from '../context/index.ts';
import type { Sql } from './postgres/client.ts';

export async function seed(sql: Sql, dir: string, ownerId: string | undefined): Promise<void> {
  if (ownerId === undefined) {
    log.info({}, 'seed: skipped');
    return;
  }
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => name.endsWith('.sql'))
        .sort()
    : [];
  await sql.begin(async (tx) => {
    await tx`select set_config('splittrip.seed_owner_id', ${ownerId}, true)`;
    for (const file of files) await tx.unsafe(readFileSync(join(dir, file), 'utf8')).simple();
  });
  log.info({ files }, 'seed: applied');
}
