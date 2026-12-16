'use client';

import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePathname, useSearchParams } from 'next/navigation';
import { CaretUpDown, SignOut, UserSwitch } from '@phosphor-icons/react/dist/ssr';
import { NavEntry, PageSearch, Sidebar as Side, type PageHit } from '@norma/charte/ds/Sidebar';
import { RailSection, RailSections } from '@norma/charte/ds/RailNav';
import { BASE_ICONS, BaseNav } from '@norma/charte/ds/BaseNav';
import { baseNav } from '@norma/charte/ds/base-nav';
import { useCoque } from '@norma/charte/ds/AppShell';
import { ToolLogo } from '@norma/charte/ds/ToolLogo';
import { ICONS, Icon, type IconName } from '@/components/ui/Icon';
import { msg } from '@/i18n';
import { useApp } from './AppProvider';
import type { Screen } from '@/lib/context';
import { hiddenBase } from './nav-model';
import styles from './Sidebar.module.css';

/**
 * The common block of the suite (Norma 2.4, norma/charte/COQUE.md § 2 bis), first under the page search: Home, My tasks,
 * My approvals, then Codex's two business entries, Documents (the browser, Codex's register) and My documents (those the
 * person owns). Codex keeps its routes: Validations holds « Mes approbations » (its view « Toute la suite »), the browser
 * the register. Labels: English sources of norma/charte/ds/base-nav.ts, their French from TACHES_FR (src/i18n/fr.ts).
 */
export const BASE_PATHS = { tasks: '/mes-taches', approvals: '/validations', documents: '/explorateur', mydocuments: '/mes-documents' } as const;

/**
 * The other screens of the sidebar, after the common block, one icon each (Norma 3.4, COQUE.md § 2 quater, CX-N11):
 * Search and Archiving are one page, so entries; Departments and Administration are sections (their pages in the
 * accordion of the expanded bar, in the flyout of the rail). `label` is the English source string (src/i18n).
 */
const ITEMS: { key: Screen; href: string; icon: IconName; label: string }[] = [
  { key: 'search', href: '/recherche', icon: 'search', label: msg('Search') },
  { key: 'departments', href: '/departements', icon: 'building', label: msg('Departments') },
  { key: 'retention', href: '/archivage', icon: 'archive', label: msg('Archiving & retention') },
  { key: 'admin', href: '/administration', icon: 'shield', label: msg('Administration') },
];

/** Tabs of Administration, in its section and the page search (the hand-over tab depends on the person: left to the page). */
export const ADMIN_TABS = [
  ['registry', msg('Type register')], ['functions', msg('Functions & workflows')], ['roles', msg('Roles & permissions')], ['org', msg('Organisation')],
  ['vocab', msg('Vocabularies')], ['templates', msg('Templates (QMS)')], ['audit', msg('Audit log')],
] as const;

export function activeScreen(pathname: string): Screen | 'document' | 'help' {
  if (pathname.startsWith('/documents/')) return 'document';
  if (pathname === '/aide' || pathname.startsWith('/aide/')) return 'help';
  if (pathname.startsWith('/explorateur')) return 'explorer';
  if (pathname.startsWith('/validations')) return 'workflow';
  return ITEMS.find((i) => pathname.startsWith(i.href))?.key ?? 'home';
}

/**
 * The sidebar of the common shell (Norma 2.0, norma/charte/COQUE.md § 2): brand, page search (⌘K), the screens the role
 * may open, then at the bottom the linked app, the help and the design notes above the person (simulated, or signed in
 * through Clavis). Neither the language nor the display here: they are in each page header.
 */
export function Sidebar({ screens, user, roleTitle, keystoneUrl, signOut = false, others = { tasks: 0, approvals: 0 } }: {
  screens: Record<Screen, boolean>;
  /** Open tasks and approvals of the person in the other tools of the suite (lib/suite-tasks.ts otherToolsCounts). */
  others?: { tasks: number; approvals: number };
  user: { name: string; initials: string };
  roleTitle: string;
  keystoneUrl: string;
  /** Signed in through Clavis (CODEX_AUTH=clavis): the person is not simulated, the menu signs out. */
  signOut?: boolean;
}) {
  const { tr, todo, data } = useApp();
  const hidden = hiddenBase(screens);
  const departments = useMemo(() => data.departments.filter((x) => x.active), [data.departments]);

  // Every page the person may open: the screens, Help, the tabs of Administration and the department pages.
  const pages = useMemo<PageHit[]>(() => {
    const base = baseNav('codex', { paths: BASE_PATHS, hidden: hiddenBase(screens) });
    const out: PageHit[] = base.map((it) => ({ href: it.href, icon: BASE_ICONS[it.icon], label: tr(it.label) }));
    out.push(...ITEMS.filter((it) => screens[it.key]).map((it) => ({ href: it.href, icon: ICONS[it.icon], label: tr(it.label) })));
    out.push({ href: '/aide', icon: ICONS.help, label: tr('Help') });
    if (screens.admin) {
      for (const [tab, key] of ADMIN_TABS) out.push({ href: adminHref(tab), icon: ICONS.shield, label: tr(key), section: tr('Administration') });
    }
    if (screens.departments) {
      for (const d of departments) out.push({ href: departmentHref(d.key), icon: ICONS.building, label: d.label, section: tr('Departments') });
    }
    return out;
  }, [screens, tr, departments]);
  // Badges of the common block: Codex's own open items as the bell holds them (« À traiter », AppProvider: an approval
  // step is an approval, anything else a task), plus those of the other tools of the suite.
  const steps = todo.filter((a) => a.kind === 'step').length;
  const counts = { tasks: others.tasks + todo.length - steps, approvals: others.approvals + steps };
  const pathname = usePathname();
  const sc = activeScreen(pathname);
  const entry = (key: Screen) => {
    const it = ITEMS.find((i) => i.key === key)!;
    return <NavEntry key={key} href={it.href} icon={ICONS[it.icon]} label={tr(it.label)} active={sc === key} />;
  };

  return (
    <Side
      name="Codex"
      logo={<ToolLogo code="codex" />}
      // The person alone (Norma 3.4, Q5): simulating a user or signing out, and the linked app, are in their menu.
      footer={<PersonMenu user={user} roleTitle={roleTitle} keystoneUrl={keystoneUrl} signOut={signOut} />}
    >
      <PageSearch pages={pages}>
        <BaseNav
          tool="codex"
          paths={BASE_PATHS}
          counts={counts}
          hidden={hidden}
          // A document's record belongs to the register (Documents).
          active={sc === 'document' ? 'documents' : undefined}
          pathname={pathname}
        />
        <RailSections>
          {screens.search && entry('search')}
          {screens.departments && (
            <RailSection label={tr('Departments')} icon={ICONS.building} active={sc === 'departments'}>
              <NavEntry href="/departements" icon={ICONS.building} label={tr('All departments')} active={pathname === '/departements'} item />
              {departments.map((d) => (
                <NavEntry key={d.key} href={departmentHref(d.key)} icon={ICONS.building} label={d.label} active={pathname === departmentHref(d.key)} item />
              ))}
            </RailSection>
          )}
          {screens.retention && entry('retention')}
          {screens.admin && (
            <RailSection label={tr('Administration')} icon={ICONS.shield} active={sc === 'admin'}>
              {/* The tab is read in the URL: the entries wait for it without holding the rest of the bar. */}
              <Suspense fallback={<AdminEntries on={false} />}>
                <AdminTabs on={sc === 'admin'} />
              </Suspense>
            </RailSection>
          )}
        </RailSections>
      </PageSearch>
    </Side>
  );
}

const adminHref = (tab: string) => `/administration${tab === 'registry' ? '' : `?tab=${tab}`}`;
const departmentHref = (key: string) => `/departements/${encodeURIComponent(key)}`;

function AdminTabs({ on }: { on: boolean }) {
  const tab = useSearchParams().get('tab') ?? 'registry';
  return <AdminEntries on={on} tab={tab} />;
}

function AdminEntries({ on, tab }: { on: boolean; tab?: string }) {
  const { tr } = useApp();
  return ADMIN_TABS.map(([key, label]) => (
    <NavEntry key={key} href={adminHref(key)} icon={ICONS.shield} label={tr(label)} active={on && tab === key} item />
  ));
}

/**
 * The person at the foot of the bar (Norma 3.4, COQUE.md § 2 quater, Q5): their menu holds « Simulate a user »
 * (demonstration) or « Sign out » (Clavis), then the linked app (Keystone, new tab). Help and the design notes are in
 * the page header's help button (HelpMenu).
 */
function PersonMenu({ user, roleTitle, keystoneUrl, signOut }: { user: { name: string; initials: string }; roleTitle: string; keystoneUrl: string; signOut: boolean }) {
  const { tr, open } = useApp();
  const { closeNav } = useCoque();
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  // The menu is placed in <body> above the person (the glass panel of the bar would clip it in the rail).
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null);
  useLayoutEffect(() => {
    if (!menu) return;
    const place = () => {
      const r = button.current?.getBoundingClientRect();
      if (r) setPos({ left: r.left, bottom: window.innerHeight - r.top + 6 });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => { const t = e.target as Node; if (!ref.current?.contains(t) && !button.current?.contains(t)) setMenu(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setMenu(false); button.current?.focus(); } };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey); };
  }, [menu]);
  return (
    <div className={styles.person}>
      {menu && createPortal(
        <div ref={ref} className={`elev-md ${styles.menu}`} role="menu" aria-label={user.name} style={pos ? { left: pos.left, bottom: pos.bottom } : { visibility: 'hidden' }}>
          {signOut ? (
            <form method="post" action="/auth/deconnexion">
              <button type="submit" role="menuitem" className={styles.row}>
                <SignOut size={15} aria-hidden /><span>{tr('Sign out')}</span>
              </button>
            </form>
          ) : (
            <button type="button" role="menuitem" className={styles.row} onClick={() => { setMenu(false); closeNav(); open({ kind: 'user' }); }}>
              <UserSwitch size={15} aria-hidden /><span>{tr('Simulate a user')}</span>
            </button>
          )}
          <div className={styles.sep} role="separator" />
          <div className={styles.overline}>{tr('Linked app')}</div>
          <a href={keystoneUrl} target="_blank" rel="noreferrer" role="menuitem" className={styles.row} onClick={() => setMenu(false)}>
            <span className={styles.linkedMark} aria-hidden="true">K</span>
            <span>Keystone</span>
            <Icon name="external" size={12} sw={1.8} className={styles.external} />
          </a>
        </div>,
        document.body,
      )}
      <button ref={button} type="button" className="coque-user" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)}>
        <span className="coque-avatar">{user.initials}</span>
        <span className="coque-who">
          <span className="coque-who-name">{user.name}</span>
          <span className="coque-who-role ellipsis">{roleTitle}</span>
        </span>
        <CaretUpDown size={14} className="coque-user-caret" aria-hidden />
      </button>
    </div>
  );
}
