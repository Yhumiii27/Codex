import type { RailShape } from '@norma/charte/ds/coque-rules';
import type { SimRole } from '@/lib/i18n';
import type { Screen } from '@/lib/context';

/**
 * What each role may open (the screens of the sidebar), without the permission matrix: `admin` is its « admin »
 * permission (src/lib/context.ts; by default the records manager only). Pure, shared by the context and the tests.
 */
export function screensFor(role: SimRole, admin: boolean): Record<Screen, boolean> {
  return { home: true, explorer: true, search: true, departments: true, workflow: role !== 'auditeur', retention: role !== 'collaborateur', admin };
}

/**
 * The business entries of the common block the role does not see (« Documents » when the browser is closed). The common
 * three always show (COQUE.md § 2 bis.1, `baseNav`): « Mes approbations » stays for the auditor, whom it opens on the
 * view « Toute la suite » (the approvals of the other tools) while Codex's workflows stay closed to them.
 */
export function hiddenBase(screens: Record<Screen, boolean>): string[] {
  return screens.explorer ? [] : ['documents'];
}

/** Rows after the common block, one icon each (Norma 3.4, COQUE.md § 2 quater): a section with one page is an entry. */
export type RailRow = 'search' | 'departments' | 'retention' | 'admin';
export const RAIL_ROWS: readonly RailRow[] = ['search', 'departments', 'retention', 'admin'];

export function railRowsFor(screens: Record<Screen, boolean>): RailRow[] {
  return RAIL_ROWS.filter((r) => screens[r]);
}

/** The shape of the rail checked by `railProblem` (common block, sections, no selector, the person in the footer). */
export function railShapeFor(screens: Record<Screen, boolean>): RailShape {
  return { base: 5 - hiddenBase(screens).length, sections: railRowsFor(screens).length };
}
