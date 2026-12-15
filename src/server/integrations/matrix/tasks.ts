import 'server-only';
// Tasks and approvals of the whole suite (Norma 2.4, contract norma/contrats/taches-v1.md § 4): read in matrix.pub_taches
// for the person signed in (`personne_id` = their Clavis person, users.clavis_person_id, and `pour_le_compte_de` for their
// stand-ins), with matrix.pub_taches_sources for the « source unavailable » banner (CODEX_SUITE_TASKS=views, link `lecture
// matrix.pub_taches` granted by Matrix). Mode `simulation`: fictitious rows of the other tools (demonstration). Never
// throws: a view that cannot be read gives the banner « Matrix : source indisponible », an empty view an empty list.
import { dedupe, PUB_TACHES_COLUMNS, type TaskRow } from '@norma/charte/ds/task-rules';
import type { Db } from '@/db';
import { logger } from '@/lib/log';
import { simulatedSuiteTasks, taskRowOf, type SuiteTasksMode } from '@/lib/suite-tasks-rules';

const log = logger('matrix');

export const SUITE_TASKS_VIEWS = { tasks: 'matrix.pub_taches', sources: 'matrix.pub_taches_sources' } as const;

export interface SuiteTasks {
  rows: TaskRow[];
  /** Tools whose publication could not be read (banner). */
  unavailable: string[];
  /** The rows of the other tools are the demonstration's simulation. */
  simulated: boolean;
}

/** The person's rows of the whole suite (Codex's own included, as Matrix gathered them), each task once. */
export async function readSuiteTasks(db: Db, opts: { mode: SuiteTasksMode; personId: string | null; today: string }): Promise<SuiteTasks> {
  if (opts.mode === 'off') return { rows: [], unavailable: [], simulated: false };
  if (opts.mode === 'simulation') return { rows: dedupe(simulatedSuiteTasks(opts.today)), unavailable: [], simulated: true };
  // A person not linked to Clavis has no identity in the suite: nothing of the other tools is theirs.
  if (!opts.personId) return { rows: [], unavailable: [], simulated: false };
  try {
    const { rows } = await db.$client.query<Record<string, unknown>>(
      `select ${PUB_TACHES_COLUMNS.join(', ')} from ${SUITE_TASKS_VIEWS.tasks} where personne_id::text = $1 or pour_le_compte_de::text = $1`,
      [opts.personId],
    );
    const read = dedupe(rows.map(taskRowOf).filter((x): x is TaskRow => !!x));
    let unavailable: string[] = [];
    try {
      unavailable = (await db.$client.query<{ outil: string }>(`select outil from ${SUITE_TASKS_VIEWS.sources} where etat <> 'ok' order by outil`)).rows.map((x) => x.outil);
    } catch (err) {
      log.info(`${SUITE_TASKS_VIEWS.sources} not readable`, { err });
    }
    return { rows: read, unavailable, simulated: false };
  } catch (err) {
    log.warn(`${SUITE_TASKS_VIEWS.tasks} not readable`, { err });
    return { rows: [], unavailable: ['matrix'], simulated: false };
  }
}
