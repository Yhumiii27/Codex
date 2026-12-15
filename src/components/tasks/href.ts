import type { CalendarMode, TaskView } from '@norma/charte/ds/task-rules';

/** « Toute la suite » or « Cet outil » (TA-15). */
export type TaskScope = 'suite' | 'outil';

/** URL of « Mes tâches » with its state; defaults left out (list, whole suite, this month). */
export function tasksHref(o: { view?: TaskView; scope?: TaskScope; mode?: CalendarMode; date?: string }): string {
  const p = new URLSearchParams();
  if (o.view && o.view !== 'liste') p.set('vue', o.view);
  if (o.scope === 'outil') p.set('portee', 'outil');
  if (o.mode === 'semaine') p.set('mode', 'semaine');
  if (o.date) p.set('date', o.date);
  const qs = p.toString();
  return `/mes-taches${qs ? `?${qs}` : ''}`;
}
