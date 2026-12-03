import { describe, expect, it } from 'vitest';
import { PUB_TACHES_COLUMNS as NORMA_COLUMNS } from '@norma/charte/ds/task-rules';
import { PUB_TACHES, PUB_TACHES_COLUMNS } from '@/server/publications/definitions';
import { closingOf, isSensitive, publicBase, taskIdOf, taskLink, taskTitle, type TaskDoc } from '@/lib/task-publication';

const doc = (x: Partial<TaskDoc> = {}): TaskDoc => ({ id: 'PRO-QUA-0001', title: 'Maîtrise des documents', conf: 'interne', typeCode: 'PRO', projectCode: null, projectConfidential: false, ...x });

describe('publication of the tasks (contract taches-v1)', () => {
  it('keeps the columns of the contract, in order, in the reference query', () => {
    expect([...PUB_TACHES_COLUMNS]).toEqual([...NORMA_COLUMNS]);
    const aliases = [...PUB_TACHES.matchAll(/ AS ([a-z_]+)/g)].map((m) => m[1]);
    expect(aliases).toEqual([...NORMA_COLUMNS]);
  });

  it('never names a confidential document, a personnel file or a document of a confidential project', () => {
    expect(taskTitle(doc())).toBe('PRO-QUA-0001 — Maîtrise des documents');
    for (const d of [doc({ conf: 'confidentiel' }), doc({ conf: 'tres_confidentiel' }), doc({ typeCode: 'DPE' }), doc({ projectConfidential: true })]) {
      expect(isSensitive(d)).toBe(true);
      expect(taskTitle(d)).toBe('PRO-QUA-0001');
    }
  });

  it('identifies each step of a circuit, and builds absolute links', () => {
    expect(taskIdOf({ kind: 'step', key: 'step:W-12' }, 2)).toBe('step:W-12-2');
    expect(taskIdOf({ kind: 'review', key: 'review:PRO-QUA-0001' }, null)).toBe('review:PRO-QUA-0001');
    expect(taskLink(publicBase('https://codex.example/'), '/validations?r=W-1')).toBe('https://codex.example/validations?r=W-1');
    expect(publicBase('http://codex.example')).toBe('http://localhost:3100');
    expect(publicBase(undefined)).toBe('http://localhost:3100');
  });

  it('says how an approval ended', () => {
    const step = { idx: 1, assigneeId: 'head', date: '2026-10-10' };
    expect(closingOf('approbation', step, { step: 2, outcome: null, closedBy: null }, 'head')).toEqual({ state: 'faite', result: 'approuvee' });
    expect(closingOf('approbation', { ...step, date: null }, { step: 1, outcome: 'rejected', closedBy: 'head' }, 'head')).toEqual({ state: 'faite', result: 'refusee' });
    expect(closingOf('approbation', { ...step, date: null }, { step: 1, outcome: 'recalled', closedBy: 'owner' }, 'head')).toEqual({ state: 'annulee', result: null });
    expect(closingOf('approbation', { ...step, assigneeId: 'quality2' }, { step: 1, outcome: null, closedBy: null }, 'head')).toEqual({ state: 'annulee', result: null });
    expect(closingOf('tache', null, null, 'owner')).toEqual({ state: 'faite', result: null });
  });
});
