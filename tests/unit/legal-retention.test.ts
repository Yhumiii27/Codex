import { describe, expect, it } from 'vitest';
import { TYPES } from '@/db/registry';
import { RECORD_CATEGORIES } from '@/lib/records';

// DPE-1 (owner, 30 November 2026): every document type carries the legal retention that applies to it
// (docs/conservation-legale.md), and no rule of Codex is shorter than a sourced legal minimum.

const byCode = new Map(TYPES.map((t) => [t.code, t]));

describe('legal retention of the register (docs/conservation-legale.md)', () => {
  it('every type says first whether a legal duration applies', () => {
    for (const t of TYPES) expect(t.retention.basis, t.code).toMatch(/^(Durée légale|Aucune durée légale)/);
  });

  it.each<[string, number, string]>([
    // C. com. L123-22: accounting documents and supporting pieces, 10 years.
    ['FIN', 10, 'fiscal_year_end'],
    ['COM', 10, 'fiscal_year_end'],
    ['PO', 10, 'fiscal_year_end'],
    // C. trav. L4121-3-1: the DUERP and its versions, 40 years.
    ['RSQ', 40, 'creation'],
    // C. trav. D4711-3: reports of the regulatory checks, 5 years at least, after the last one.
    ['MNT', 5, 'asset_life'],
    // Dir. 2006/42/CE ann. VII, Dir. 2014/68/UE art. 6: technical documentation, 10 years.
    ['COC', 10, 'project_end'],
    ['CER', 10, 'project_end'],
  ])('%s keeps at least %i years after %s', (code, years, trigger) => {
    const t = byCode.get(code)!;
    expect(t.retention.trigger).toBe(trigger);
    expect(t.retention.years).toBeGreaterThanOrEqual(years);
  });

  it('each category of the personnel file says what its retention rests on', () => {
    for (const c of RECORD_CATEGORIES) expect(c.basis, c.code).toMatch(/^(Durée légale|Aucune durée)/);
    // Expense receipts are accounting pieces: kept until the date Cursus computes (10 years, C. com. L123-22).
    for (const code of ['expense', 'expense_health']) expect(RECORD_CATEGORIES.find((c) => c.code === code)!.basis).toContain('L123-22');
  });
});
