import { describe, expect, it } from 'vitest';
import { RAIL_MAX_ROWS, railProblem, railRows } from '@norma/charte/ds/coque-rules';
import { SIM_ROLES } from '@/lib/i18n';
import { railRowsFor, railShapeFor, screensFor } from '@/components/shell/nav-model';

// The one-level bar of Norma 3.4 (norma/charte/COQUE.md § 2 quater, CX-N11): common block, one icon per section, the
// person alone in the footer; it fits a 1366 × 768 screen (12 rows at most) for every role, with or without the
// « admin » permission of the matrix (by default the records manager only).
describe('Sidebar: one-level bar (Norma 3.4)', () => {
  it.each(SIM_ROLES.flatMap((role) => [[role, false], [role, true]] as const))('%s (admin %s) fits the rail', (role, admin) => {
    const shape = railShapeFor(screensFor(role, admin));
    expect(railProblem(shape)).toBeNull();
    expect(railRows(shape)).toBeLessThanOrEqual(RAIL_MAX_ROWS);
  });

  it('gives the records manager 10 rows: 5 common entries, Search, Departments, Archiving, Administration, the person', () => {
    const screens = screensFor('gestionnaire', true);
    expect(railRowsFor(screens)).toEqual(['search', 'departments', 'retention', 'admin']);
    expect(railRows(railShapeFor(screens))).toBe(10);
  });

  it('keeps the common three for every role, Archiving away from the contributor', () => {
    expect(railShapeFor(screensFor('auditeur', false)).base).toBe(5);
    expect(railRowsFor(screensFor('collaborateur', false))).toEqual(['search', 'departments']);
    expect(railRows(railShapeFor(screensFor('collaborateur', false)))).toBe(8);
  });
});
