import { describe, expect, it } from 'vitest';
import { baseNav, baseNavProblems } from '@norma/charte/ds/base-nav';
import { rowProblems } from '@norma/charte/ds/task-rules';
import { BASE_PATHS } from '@/components/shell/Sidebar';
import { checkConfig } from '@/lib/config-check';
import { mergeSuite, ownTaskRow, simulatedSuiteTasks, suiteTasksMode, taskRowOf } from '@/lib/suite-tasks-rules';

// The common block of the menus and « Mes tâches » (Norma 2.4, norma/charte/COQUE.md § 2 bis): pure rules.

describe('the common block of Codex', () => {
  it('is Home, My tasks, My approvals, then Documents and My documents, on Codex’s routes', () => {
    const items = baseNav('codex', { paths: BASE_PATHS });
    expect(baseNavProblems(items)).toEqual([]);
    expect(items.map((i) => [i.id, i.href])).toEqual([
      ['home', '/'], ['tasks', '/mes-taches'], ['approvals', '/validations'], ['documents', '/explorateur'], ['mydocuments', '/mes-documents'],
    ]);
  });
});

describe('CODEX_SUITE_TASKS', () => {
  it('defaults to the simulation with the simulated user, off with Clavis; an unknown value reads as off', () => {
    expect(suiteTasksMode({})).toBe('simulation');
    expect(suiteTasksMode({ CODEX_AUTH: 'clavis' })).toBe('off');
    expect(suiteTasksMode({ CODEX_SUITE_TASKS: 'Views' })).toBe('views');
    expect(suiteTasksMode({ CODEX_SUITE_TASKS: 'matrix' })).toBe('off');
  });

  it('is checked at startup', () => {
    const codes = (env: Record<string, string>) => checkConfig(env, { production: true }).filter((f) => f.code.startsWith('suite_tasks')).map((f) => `${f.severity}:${f.code}`);
    expect(codes({ CODEX_SUITE_TASKS: 'matrix' })).toEqual(['error:suite_tasks_unknown']);
    expect(codes({ CODEX_SUITE_TASKS: 'views' })).toEqual([]);
    expect(codes({ CODEX_SUITE_TASKS: 'simulation', CODEX_AUTH: 'clavis' })).toEqual(['warn:suite_tasks_simulated']);
  });
});

describe('rows of the suite', () => {
  it('the simulation keeps to the contract and holds no row of Codex', () => {
    const rows = simulatedSuiteTasks('2026-10-10', new Date('2026-10-10T08:00:00Z'));
    expect(rows.flatMap(rowProblems)).toEqual([]);
    expect(rows.some((r) => r.outil === 'codex')).toBe(false);
  });

  it('reads dates and identifiers as the components expect, and leaves out a row out of the contract', () => {
    const [ok] = simulatedSuiteTasks('2026-10-10');
    expect(taskRowOf({ ...ok, echeance: new Date('2026-10-14T00:00:00Z'), maj_le: new Date('2026-10-10T08:00:00Z'), version: 3 })).toMatchObject({ echeance: '2026-10-14', maj_le: '2026-10-10T08:00:00.000Z', version: '3' });
    expect(taskRowOf({ ...ok, etat: 'inconnu' })).toBeNull();
  });

  it('puts Codex’s own rows in place of Codex’s rows read back from Matrix', () => {
    const own = ownTaskRow({ key: 'step:W-1', kind: 'step', docId: 'PRO-QUA-0001', docTitle: 'Procédure', detail: '', note: null, href: '/validations?r=W-1', due: null }, { taskId: 'step:W-1-0', personId: 'p', lang: 'fr', now: '2026-10-10T08:00:00Z' });
    expect(own).toMatchObject({ outil: 'codex', nature: 'approbation', titre: 'PRO-QUA-0001 — Procédure', actions: ['ouvrir'] });
    const other = simulatedSuiteTasks('2026-10-10');
    const merged = mergeSuite([...other, { ...own, titre: 'ancien' }], [own]);
    expect(merged.filter((r) => r.outil === 'codex')).toEqual([own]);
    expect(merged).toHaveLength(other.length + 1);
  });
});
