// « Mes tâches » and « Mes approbations » of the whole suite (Norma 2.4, norma/charte/COQUE.md § 2 bis, contract
// norma/contrats/taches-v1.md § 4): pure rules, no database. The reading of matrix.pub_taches is in
// src/server/integrations/matrix/tasks.ts, the merge with Codex's own items in lib/suite-tasks.ts.
import { addDays, dedupe, rowProblems, type TaskRow } from '@norma/charte/ds/task-rules';
import type { Lang } from './i18n';
import type { MyAction } from './queries';
import { TASK_TYPES } from './task-publication';

/**
 * Where the tasks of the other tools come from (CODEX_SUITE_TASKS): `views` reads matrix.pub_taches (link `lecture
 * matrix.pub_taches` granted by Matrix), `simulation` shows fictitious rows of the other tools (demonstration), `off` shows
 * Codex's own items only. Default: simulation with the simulated user (CODEX_AUTH=demo), off when signing in through Clavis.
 */
export type SuiteTasksMode = 'off' | 'simulation' | 'views';
export const SUITE_TASKS_MODES: readonly SuiteTasksMode[] = ['off', 'simulation', 'views'];

type Env = Readonly<Record<string, string | undefined>>;

/** The mode read from the environment; an unknown value is reported by lib/config-check.ts and read as off. */
export function suiteTasksMode(env: Env = process.env): SuiteTasksMode {
  const raw = env.CODEX_SUITE_TASKS?.trim().toLowerCase();
  if (!raw) return env.CODEX_AUTH?.trim().toLowerCase() === 'clavis' ? 'off' : 'simulation';
  return (SUITE_TASKS_MODES as readonly string[]).includes(raw) ? (raw as SuiteTasksMode) : 'off';
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : typeof v === 'string' ? v : null);
const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === 'string' ? v.slice(0, 10) : null);

/** A row of matrix.pub_taches as the charte's components read it; null when it breaks the contract (left out). */
export function taskRowOf(r: Record<string, unknown>): TaskRow | null {
  const row = {
    ...r,
    echeance: day(r.echeance),
    cree_le: iso(r.cree_le) ?? undefined,
    maj_le: iso(r.maj_le) ?? '',
    personne_id: r.personne_id == null ? '' : String(r.personne_id),
    pour_le_compte_de: r.pour_le_compte_de == null ? null : String(r.pour_le_compte_de),
    actions: Array.isArray(r.actions) ? r.actions : [],
    version: r.version == null ? '' : String(r.version),
  } as unknown as TaskRow;
  return rowProblems(row).length ? null : row;
}

/** The person of the simulation: the rows are given to whoever looks (demonstration only). */
const DEMO_PERSON = '00000000-0000-4000-8000-000000000001';

/**
 * Fictitious rows of the other tools (simulation), dated from the business day `today`: never a real person or project
 * (Keystone's demonstration codes). Never a row of Codex: Codex's own items come from « À traiter ».
 */
export function simulatedSuiteTasks(today: string, now = new Date()): TaskRow[] {
  const at = now.toISOString();
  const base = { personne_id: DEMO_PERSON, pour_le_compte_de: null, resultat: null, sensible: false, decision_a_distance: false, site: null, filiale: null, cree_le: at, maj_le: at } as const;
  return [
    { ...base, outil: 'keystone', tache_id: 'activity:HLT-026-DOC-07', nature: 'tache', type: 'activity', type_libelle: 'Activité du planning', type_libelle_en: 'Planning activity', objet_ref: 'HLT-026', titre: 'Dossier de fin d’affaire : rassembler les plans conformes', etat: 'en_cours', echeance: addDays(today, 4), priorite: 'haute', actions: ['ouvrir', 'commenter'], projet: 'HLT-026', lien: 'https://keystone.example/projects/HLT-026/schedule', version: '3' },
    { ...base, outil: 'keystone', tache_id: 'deliverable:NDC-031-LIV-12', nature: 'approbation', type: 'deliverable', type_libelle: 'Livrable à accepter', type_libelle_en: 'Deliverable to accept', objet_ref: 'NDC-031', titre: 'Notice d’utilisation de la ligne de conditionnement', etat: 'a_faire', echeance: addDays(today, -1), priorite: 'normale', actions: ['ouvrir', 'approuver', 'refuser'], projet: 'NDC-031', lien: 'https://keystone.example/projects/NDC-031/deliverables', version: '2' },
    { ...base, outil: 'vigie', tache_id: 'action:AC-260152', nature: 'tache', type: 'action', type_libelle: 'Action QSE', type_libelle_en: 'QHSE action', objet_ref: 'AC-260152', titre: 'Mettre à jour la procédure de consignation après l’audit interne', etat: 'a_faire', echeance: addDays(today, 9), priorite: 'normale', actions: ['ouvrir'], projet: null, lien: 'https://vigie.example/actions?sel=AC-260152', version: '1' },
    { ...base, outil: 'vigie', tache_id: 'eco-approbation:ECO-2026-044:pm', nature: 'approbation', type: 'eco_key', type_libelle: 'Clé d’un ordre de modification', type_libelle_en: 'Engineering change key', objet_ref: 'ECO-2026-044', titre: 'Remplacement du capteur de niveau — clé chef de projet', etat: 'a_faire', echeance: addDays(today, 3), priorite: 'haute', actions: ['ouvrir', 'approuver', 'refuser'], projet: 'HLT-026', lien: 'https://vigie.example/modifications-techniques?sel=ECO-2026-044', version: '2' },
    { ...base, outil: 'arche', tache_id: 'step:CPX-APM-2026-03-G2', nature: 'approbation', type: 'circuit_step', type_libelle: 'Étape du circuit G2', type_libelle_en: 'G2 workflow step', objet_ref: 'CPX-APM-2026-03', titre: 'Passage du jalon G2 — avis de la direction industrielle', etat: 'faite', resultat: 'approuvee', echeance: addDays(today, -2), priorite: 'normale', actions: ['ouvrir'], projet: null, lien: 'https://arche.example/capex/CPX-APM-2026-03', version: '5' },
  ];
}

/**
 * One item of « À traiter » (lib/queries.ts myActions) as a row of « Mes tâches » for its person, shown inside Codex: the
 * same identifier, nature, type and actions as the published row (lib/published-tasks.ts), so that the copy read back
 * from matrix.pub_taches is the same task; the document's title in full (the person sees the document), a link inside
 * Codex. No transition is open: the work is done on the document, the decision in the workflow.
 */
export function ownTaskRow(a: MyAction, o: { taskId: string; personId: string; lang: Lang; now: string }): TaskRow {
  const type = TASK_TYPES[a.kind];
  return {
    outil: 'codex', tache_id: o.taskId, nature: type.nature, type: a.kind, type_libelle: o.lang === 'en' ? type.en : type.fr, type_libelle_en: type.en,
    objet_ref: a.docId, titre: `${a.docId} — ${a.docTitle}`, personne_id: o.personId, pour_le_compte_de: null, etat: 'a_faire', resultat: null,
    echeance: a.due, priorite: 'normale', actions: ['ouvrir'], decision_a_distance: false, sensible: false, projet: null, site: null, filiale: null,
    lien: a.href, version: '0', cree_le: o.now, maj_le: o.now,
  };
}

/**
 * The person's list: Codex's own rows (live, from « À traiter », and those closed lately) in place of Codex's rows read
 * back from Matrix (the same tasks, published a few minutes earlier), then every other tool's, each task once.
 */
export function mergeSuite(suite: readonly TaskRow[], own: readonly TaskRow[]): TaskRow[] {
  return [...dedupe(suite.filter((r) => r.outil !== 'codex')), ...dedupe(own)];
}
