import { FilterBar } from '@norma/charte/ds/FilterBar';
import { Segmented } from '@norma/charte/ds/Segmented';
import { TASK_VIEWS, type CalendarMode, type TaskView } from '@norma/charte/ds/task-rules';
import { PageHeader } from '@/components/shell/PageHeader';
import { tasksHref, type TaskScope } from '@/components/tasks/href';
import { SuiteTasksView } from '@/components/tasks/SuiteTasks';
import { msg } from '@/i18n';
import { getCtx } from '@/lib/context';
import { oneEach } from '@/lib/search';
import { personTasks } from '@/lib/suite-tasks';
import { screenTitle } from '@/lib/titles';

export function generateMetadata() {
  return screenTitle(msg('My tasks'));
}

/**
 * « Mes tâches » (Norma 2.4, norma/charte/COQUE.md § 2 bis.4): every task of the person in the whole suite — list, board,
 * calendar —, Codex's own (« À traiter ») and the other tools' read in matrix.pub_taches; the tabs « Toute la suite » /
 * « Cet outil » (TA-15). Open to every role: someone with nothing to do sees an empty list.
 */
export default async function MyTasksPage({ searchParams }: PageProps<'/mes-taches'>) {
  const sp = oneEach(await searchParams);
  const ctx = await getCtx();
  const { tr } = ctx;
  const tasks = await personTasks(ctx);
  const view: TaskView = (TASK_VIEWS as readonly string[]).includes(sp.vue ?? '') ? (sp.vue as TaskView) : 'liste';
  const scope: TaskScope = sp.portee === 'outil' ? 'outil' : 'suite';
  const mode: CalendarMode = sp.mode === 'semaine' ? 'semaine' : 'mois';
  const date = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? sp.date : tasks.today;
  // « Cet outil »: Codex's own items, shown even when Matrix cannot be read (no banner for the other tools there).
  const items = scope === 'outil' ? tasks.rows.filter((r) => r.outil === 'codex') : tasks.rows;
  return (
    <>
      <PageHeader
        title={tr('My tasks')}
        toolbar={
          <FilterBar>
            <Segmented
              className="codex-seg"
              label={tr('Scope')}
              value={scope}
              options={[
                { value: 'suite', label: tr('Whole suite'), href: tasksHref({ view, scope: 'suite' }) },
                { value: 'outil', label: tr('This tool'), href: tasksHref({ view, scope: 'outil' }) },
              ]}
            />
          </FilterBar>
        }
      />
      <div className="screen" data-screen-label="Mes tâches" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {tasks.simulated && scope === 'suite' && <p className="text-muted" style={{ margin: 0, fontSize: 12.5 }}>{tr('Tasks of the other tools simulated (demonstration data set)')}</p>}
        <SuiteTasksView items={items} today={tasks.today} view={view} scope={scope} mode={mode} date={date} unavailable={scope === 'suite' ? tasks.unavailable : []} />
      </div>
    </>
  );
}
