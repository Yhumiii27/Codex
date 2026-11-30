import 'server-only';
import { inArray, isNotNull } from 'drizzle-orm';
import { schema as s, type Db } from '@/db';
import { logger } from '@/lib/log';
import { isKeystoneDirector } from './rules';

// Keystone's portfolio directors (D-33, décision du 30 novembre 2026, règle CF-1 de Keystone): the people who hold the
// Keystone role `director` in clavis.pub_acces (application keystone) pass the gate of every confidential project.
// Codex mirrors it on users.keystone_director: the signed-in person's own flag follows Clavis on each request
// (lib/context.ts); this task, run with the « keystone » one, brings every user linked to Clavis up to date, so that the
// rules about another person (designated author, approver) see it too. Users without a Clavis person id are left as they
// are (demonstration). A view that cannot be read is a state, never an error: the flags stay as they are.

const log = logger('clavis');
const VIEW = 'clavis.pub_acces';

export type DirectorsSync = { status: 'ok'; directors: number; changed: number } | { status: 'skipped'; reason: 'no_source' };

export async function syncKeystoneDirectors(db: Db): Promise<DirectorsSync> {
  let rows: { pid: string; r: Record<string, unknown> | string }[];
  try {
    const [{ ok }] = (await db.$client.query<{ ok: boolean }>(
      `select to_regclass($1) is not null and has_table_privilege(current_user, $1, 'select') as ok`, [VIEW],
    )).rows;
    if (!ok) return { status: 'skipped', reason: 'no_source' };
    rows = (await db.$client.query<{ pid: string; r: Record<string, unknown> | string }>(
      `select v.personne_id::text as pid, to_jsonb(v) as r from ${VIEW} v where v.application = 'keystone'`,
    )).rows;
  } catch (err) {
    log.info(`${VIEW} not readable`, { err });
    return { status: 'skipped', reason: 'no_source' };
  }
  const directors = new Set(rows
    .filter((x) => isKeystoneDirector(typeof x.r === 'string' ? (JSON.parse(x.r) as Record<string, unknown>) : x.r))
    .map((x) => x.pid.toLowerCase()));
  return db.transaction(async (tx) => {
    const linked = await tx.select({ id: s.users.id, pid: s.users.clavisPersonId, flag: s.users.keystoneDirector }).from(s.users).where(isNotNull(s.users.clavisPersonId));
    const on = linked.filter((u) => !u.flag && directors.has(u.pid!.toLowerCase())).map((u) => u.id);
    const off = linked.filter((u) => u.flag && !directors.has(u.pid!.toLowerCase())).map((u) => u.id);
    if (on.length) await tx.update(s.users).set({ keystoneDirector: true }).where(inArray(s.users.id, on));
    if (off.length) await tx.update(s.users).set({ keystoneDirector: false }).where(inArray(s.users.id, off));
    return { status: 'ok' as const, directors: linked.filter((u) => directors.has(u.pid!.toLowerCase())).length, changed: on.length + off.length };
  });
}
