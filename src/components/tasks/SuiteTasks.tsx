'use client';

// « Mes tâches » and « Mes approbations » of Norma (norma/charte/ds/MyTasks.tsx, MyApprovals.tsx), state in the URL: view
// (`?vue=liste|kanban|calendrier`), scope (`?portee=suite|outil`, TA-15) and the calendar's mode and day. The rows come
// from the page (lib/suite-tasks.ts). Phase 1 of the contract (norma/contrats/taches-v1.md): nothing is decided or moved
// here; each row opens where it is done — a document or a workflow of Codex, the owner tool for the others.
import { MyApprovals } from '@norma/charte/ds/MyApprovals';
import { MyTasks } from '@norma/charte/ds/MyTasks';
import type { CalendarMode, TaskRow, TaskView } from '@norma/charte/ds/task-rules';
import { tasksHref, type TaskScope } from './href';

export function SuiteTasksView({ items, today, view, scope, mode, date, unavailable }: {
  items: TaskRow[]; today: string; view: TaskView; scope: TaskScope; mode: CalendarMode; date: string; unavailable: string[];
}) {
  return (
    <MyTasks
      tool="codex"
      items={items}
      today={today}
      view={view}
      viewHref={(v) => tasksHref({ view: v, scope })}
      unavailable={unavailable}
      calendar={{ mode, date, href: (m, d) => tasksHref({ view: 'calendrier', scope, mode: m, date: d }) }}
    />
  );
}

export function SuiteApprovalsView({ items, today, unavailable }: { items: TaskRow[]; today: string; unavailable: string[] }) {
  return <MyApprovals tool="codex" items={items} today={today} unavailable={unavailable} />;
}
