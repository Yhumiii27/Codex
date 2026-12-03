import 'server-only';
import { cache } from 'react';
import { asc, eq } from 'drizzle-orm';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getDb, schema as s, type Db } from '@/db';
import { MATRIX_ROLE, SIM_ROLES, type Lang, type Perm, type SimRole } from './i18n';
import { translatorFor, type Translate } from '@/i18n';
import { promoteDue } from './lifecycle';
import { openProjectCodes } from './access';
import { schedulerPromotes } from './scheduler-state';
import { SESSION_COOKIE, accessNow, unseal, type SessionData } from '@/server/integrations/clavis/auth';
import { authMode, clavisConfig } from '@/server/integrations/clavis/rules';

export const COOKIE_LANG = 'codex-lang';
export const COOKIE_USER = 'codex-user';
export const COOKIE_ROLE = 'codex-role';
export const DEFAULT_USER = 'cbardet'; // reference user of the design: Claire Bardet, HSE and records manager
/** Where every page leads while the database is empty (src/app/base-vide/page.tsx). */
export const EMPTY_DATABASE_PATH = '/base-vide';

export type User = typeof s.users.$inferSelect;
export type DocType = typeof s.docTypes.$inferSelect;
export type Screen = 'home' | 'explorer' | 'search' | 'departments' | 'workflow' | 'retention' | 'admin';
export type LabelAxis = 'department' | 'site' | 'family' | 'type' | 'function' | 'project' | 'program' | 'capex';

export type Ctx = {
  lang: Lang;
  L: 0 | 1;
  /** The interface strings in the user's language (English sources, src/i18n). */
  tr: Translate;
  user: User;
  role: SimRole;
  users: Map<string, User>;
  /** Display label of a reference value (department, site, family, type…). */
  label: (axis: LabelAxis, key: string | null | undefined) => string;
  departments: (typeof s.departments.$inferSelect)[];
  sites: (typeof s.sites.$inferSelect)[];
  families: (typeof s.families.$inferSelect)[];
  types: DocType[];
  typeByCode: Map<string, DocType>;
  functions: (typeof s.functions.$inferSelect)[];
  projects: (typeof s.projects.$inferSelect)[];
  programs: (typeof s.researchPrograms.$inferSelect)[];
  /** CAPEX of the subsidiaries (mirror of Arche's arche.pub_capex, src/server/integrations/arche/capex.ts), inactive ones included. */
  capex: (typeof s.capex.$inferSelect)[];
  perms: Set<Perm>;
  can: (p: Perm) => boolean;
  /** Records managers see every document, drafts included. */
  seesAll: boolean;
  /** Screens the simulated role can reach (navigation follows the mockup's rules; administration follows the matrix). */
  screens: Record<Screen, boolean>;
  userName: (id: string | null | undefined) => string;
};

/** The signed-in person (CODEX_AUTH=clavis) and their role now; else to the sign-in (or the refusal page). */
async function signedInPerson(jar: Awaited<ReturnType<typeof cookies>>, byId: Map<string, User>): Promise<{ user: User; role: SimRole }> {
  const cfg = clavisConfig();
  const session = unseal<SessionData>(cfg.sessionSecret, 'session', jar.get(SESSION_COOKIE)?.value);
  if (!session) redirect('/auth/connexion');
  let access: Awaited<ReturnType<typeof accessNow>>;
  try {
    access = await accessNow(session.pid);
  } catch {
    redirect('/auth/refus?motif=indisponible');
  }
  const { role, keystoneDirector } = access;
  if (!role) redirect('/auth/refus?motif=acces');
  const user = [...byId.values()].find((u) => u.clavisPersonId === session.pid && !u.isSystem);
  if (!user) redirect('/auth/connexion');
  // Keystone's portfolio director (D-33, décision du 30 novembre 2026), read with the role: the mirror follows Clavis at
  // once, so that the project gate of this very request (lib/access.ts, in memory and in SQL) sees the change.
  if (user.keystoneDirector !== keystoneDirector) {
    await (await getDb()).update(s.users).set({ keystoneDirector }).where(eq(s.users.id, user.id));
    user.keystoneDirector = keystoneDirector;
  }
  return { user, role };
}

/** The reference data every context is built from, read once (a request, or a task building several contexts). */
export async function loadCtxRefs(db: Db) {
  const [users, departments, sites, families, types, functions, allProjects, programs, capex, rows] = await Promise.all([
    db.select().from(s.users),
    // Code or key break a tie of ranks: the order must not follow a row's place in the table, which an update changes.
    db.select().from(s.departments).orderBy(asc(s.departments.sort), asc(s.departments.code)),
    db.select().from(s.sites).orderBy(asc(s.sites.sort), asc(s.sites.key)),
    db.select().from(s.families).orderBy(asc(s.families.sort)),
    db.select().from(s.docTypes).orderBy(asc(s.docTypes.sort), asc(s.docTypes.code)),
    db.select().from(s.functions).orderBy(asc(s.functions.sort)),
    db.select().from(s.projects).orderBy(asc(s.projects.code)),
    db.select().from(s.researchPrograms).orderBy(asc(s.researchPrograms.code)),
    db.select().from(s.capex).orderBy(asc(s.capex.code)),
    db.select().from(s.rolePermissions),
  ]);
  return { users, departments, sites, families, types, functions, allProjects, programs, capex, rows };
}
export type CtxRefs = Awaited<ReturnType<typeof loadCtxRefs>>;

/** The context of `user` acting with `role`, in `lang`, over the reference data `refs` (getCtx; ctxFor). */
async function assembleCtx(db: Db, refs: CtxRefs, user: User, role: SimRole, lang: Lang): Promise<Ctx> {
  const { users, departments, sites, families, types, functions, allProjects, programs, capex, rows } = refs;
  const byId = new Map(users.map((u) => [u.id, u]));
  // A confidential Keystone project exists only for its team (D-33, lib/access.ts): left out of every list of projects.
  const openCodes = await openProjectCodes(db, user.id, allProjects.map((p) => p.code));
  const projects = allProjects.filter((p) => openCodes.has(p.code));
  const perms = new Set(rows.filter((r) => r.role === MATRIX_ROLE[role] && r.granted).map((r) => r.perm as Perm));
  const fr = lang === 'fr';
  const labels = new Map<string, string>();
  departments.forEach((x) => labels.set(`department:${x.code}`, fr ? x.labelFr : x.labelEn));
  sites.forEach((x) => labels.set(`site:${x.key}`, fr ? x.labelFr : x.labelEn));
  families.forEach((x) => labels.set(`family:${x.key}`, fr ? x.labelFr : x.labelEn));
  types.forEach((x) => labels.set(`type:${x.code}`, fr ? x.labelFr : x.labelEn));
  functions.forEach((x) => labels.set(`function:${x.key}`, fr ? x.labelFr : x.labelEn));
  projects.forEach((x) => labels.set(`project:${x.code}`, x.name));
  programs.forEach((x) => labels.set(`program:${x.code}`, x.name));
  capex.forEach((x) => labels.set(`capex:${x.code}`, x.name));
  return {
    lang, L: fr ? 0 : 1, tr: translatorFor(lang), user, role, users: byId, departments, sites, families, types,
    typeByCode: new Map(types.map((x) => [x.code, x])), functions, projects, programs, capex, perms,
    label: (axis, key) => (key ? labels.get(`${axis}:${key}`) ?? key : '—'),
    can: (p) => perms.has(p),
    seesAll: role === 'gestionnaire',
    screens: { home: true, explorer: true, search: true, departments: true, workflow: role !== 'auditeur', retention: role !== 'collaborateur', admin: perms.has('admin') },
    userName: (id) => (id ? byId.get(id)?.name ?? id : '—'),
  };
}

/**
 * The context of another person than the one of the request, outside any request (no cookie): what a task computes for
 * each person, as the person would see it with `role` (the publication of the tasks, lib/published-tasks.ts). Never
 * used to act.
 */
export async function ctxFor(db: Db, refs: CtxRefs, user: User, role: SimRole, lang: Lang = 'fr'): Promise<Ctx> {
  return assembleCtx(db, refs, user, role, lang);
}

/** Everything a request needs to render: language, simulated user and role, reference data and permissions. */
export const getCtx = cache(async (): Promise<Ctx> => {
  const jar = await cookies();
  const db = await getDb();
  // Approved revisions whose effective date has come enter into force before anything is read, unless the scheduler of
  // this process does it (lib/scheduler.ts, every 5 minutes by default): then requests no longer pay for it.
  if (!schedulerPromotes()) await promoteDue(db);
  const lang: Lang = jar.get(COOKIE_LANG)?.value === 'en' ? 'en' : 'fr';
  const refs = await loadCtxRefs(db);
  const { users } = refs;
  // A database left empty (a server without CODEX_SEED nor CODEX_SEED_DEMO: src/db/index.ts seedIfEmpty) has nobody to
  // act as: /base-vide says how to fill it (the root layout renders that page instead of the shell, EmptyDatabase).
  if (!users.some((u) => !u.isSystem)) redirect(EMPTY_DATABASE_PATH);
  const byId = new Map(users.map((u) => [u.id, u]));
  let user: User;
  let role: SimRole;
  if (authMode() === 'clavis') {
    // Sign-in through Clavis: the person of the session cookie, and the role IT set in Clavis, read in clavis.pub_acces on
    // every request (a withdrawn access or a changed role applies at the next page). Anything missing: sign in again.
    ({ user, role } = await signedInPerson(jar, byId));
  } else {
    // System actors (Codex, Keystone, Vigie) are never a simulated person: the audit trail keeps them for automatic actions.
    const fromCookie = byId.get(jar.get(COOKIE_USER)?.value ?? '');
    user = (fromCookie && !fromCookie.isSystem ? fromCookie : undefined) ?? byId.get(DEFAULT_USER) ?? users.find((u) => !u.isSystem)!;
    const cookieRole = jar.get(COOKIE_ROLE)?.value as SimRole | undefined;
    role = cookieRole && SIM_ROLES.includes(cookieRole) ? cookieRole : SIM_ROLES.includes(user.role as SimRole) ? (user.role as SimRole) : 'collaborateur';
  }
  return assembleCtx(db, refs, user, role, lang);
});
