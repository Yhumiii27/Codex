'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { useApp } from './AppProvider';
import styles from './Bell.module.css';

/**
 * The help button of the page header and of the top bar (Norma 3.4, COQUE.md § 2 quater: what left the foot of the bar):
 * the help (/aide, what to do step by step) and the design notes (what the model is, a side panel).
 */
export function HelpMenu() {
  const { tr, open: openPanel } = useApp();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); button.current?.focus(); } };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  return (
    <div className={styles.anchor} ref={ref}>
      <button ref={button} type="button" className="btn btn-secondary btn-icon" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Icon name="help" />
        <span className="sr-only">{tr('Help')}</span>
      </button>
      {open && (
        <div className={`popover ${styles.pop}`} role="menu" aria-label={tr('Help')}>
          <Link href="/aide" role="menuitem" className={`link-plain ${styles.row}`} onClick={() => setOpen(false)}>
            <Icon name="help" size={15} style={{ flex: 'none', color: 'var(--color-accent)', marginTop: 2 }} />
            <span>{tr('Using Codex')}</span>
          </Link>
          <button type="button" role="menuitem" className={`link-plain ${styles.row} ${styles.button}`} onClick={() => { setOpen(false); openPanel({ kind: 'notes' }); }}>
            <Icon name="info" size={15} style={{ flex: 'none', color: 'var(--color-accent)', marginTop: 2 }} />
            <span>{tr('Design notes')}</span>
          </button>
        </div>
      )}
    </div>
  );
}
