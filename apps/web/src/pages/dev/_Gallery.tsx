import { useState, type ReactNode } from 'react';
import { AppShell } from '../../app/components/AppShell';
import { Avatar } from '../../app/components/Avatar';
import { Badge } from '../../app/components/Badge';
import { Button } from '../../app/components/Button';
import { DailyLimitState } from '../../app/components/DailyLimitState';
import { EmptyState } from '../../app/components/EmptyState';
import { ErrorState } from '../../app/components/ErrorState';
import { Skeleton } from '../../app/components/Skeleton';
import type { SidebarNavItem } from '../../app/components/Sidebar';
import { ToastViewport, type ToastMessage } from '../../app/components/ToastViewport';
import styles from './_Gallery.module.css';

const NAV: SidebarNavItem[] = [
  { label: 'Home', href: '/', icon: 'home' },
  { label: 'Workspaces', href: '/app', icon: 'grid' },
  { label: 'Components', href: '/dev/components', icon: 'templates', current: true },
  { label: 'Library', href: '#', icon: 'folder', enabled: false },
  { label: 'Settings', href: '/app', icon: 'settings', enabled: false },
];

// A 1x1 transparent-free inline SVG avatar; a data URL keeps the page free of network requests.
const AVATAR_URL =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#9C7A5B"/><circle cx="32" cy="26" r="11" fill="#F7F3EE"/><rect x="14" y="42" width="36" height="22" rx="11" fill="#F7F3EE"/></svg>',
  );

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={styles.section} aria-labelledby={`h-${title}`}>
      <h2 id={`h-${title}`}>{title}</h2>
      {children}
    </section>
  );
}

/** Dev-only showcase of every presentational component. Local state here only drives the demos. */
export default function Gallery() {
  const [search, setSearch] = useState('');
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [nextId, setNextId] = useState(1);

  const showToast = (): void => {
    setToasts((list) => [...list, { id: nextId, message: `Saved to your workspace (#${nextId})` }]);
    setNextId((n) => n + 1);
  };

  return (
    <>
      <AppShell
        homeHref="/"
        navItems={NAV}
        footer={{ titleLines: ['Build. Collaborate.', 'Grow together.'], caption: 'Powered by Ether' }}
        topbar={{
          searchValue: search,
          onSearchChange: setSearch,
          name: 'Vera Doe',
          initials: 'V',
          avatarUrl: AVATAR_URL,
        }}
      >
        <div className={styles.page}>
          <h1>Components</h1>
          <p className={styles.lead}>Dev-only gallery. Search value: “{search}”.</p>

          <Section title="Buttons">
            <div className={styles.row}>
              <Button variant="primary">Primary</Button>
              <Button variant="primary" icon="plus" iconPosition="before">
                With icon
              </Button>
              <Button variant="primary" loading>
                Loading
              </Button>
              <Button variant="primary" disabled>
                Disabled
              </Button>
              <Button variant="outline">Outline</Button>
              <Button variant="outline" active>
                Active
              </Button>
              <Button variant="circle" icon="plus" label="Add" />
              <Button variant="circle" icon="bell" label="Notifications" disabled />
            </div>
          </Section>

          <Section title="Badges">
            <div className={styles.row}>
              <Badge label="Powered by Claude" />
              <Badge label="Powered by Gemini" dotColor="green" />
            </div>
          </Section>

          <Section title="Avatar">
            <div className={styles.row}>
              <Avatar imageUrl={AVATAR_URL} name="Vera Doe" />
              <Avatar name="Vera Doe" />
              <Avatar initials="E" />
              <Avatar imageUrl="data:image/png;base64,broken" name="Broken Image" />
            </div>
          </Section>

          <Section title="Toast">
            <Button variant="outline" onClick={showToast}>
              Show toast
            </Button>
          </Section>

          <Section title="Skeleton">
            <div className={styles.grid}>
              <div className={styles.panel}>
                <Skeleton shape="line" lines={3} label="Loading text" />
              </div>
              <div className={styles.panel}>
                <Skeleton shape="block" label="Loading card" />
              </div>
              <div className={styles.panel}>
                <Skeleton shape="circle" label="Loading avatar" />
              </div>
            </div>
          </Section>

          <Section title="States">
            <div className={styles.grid}>
              <div className={styles.panel}>
                <EmptyState
                  heading="No workspaces yet"
                  text="Create your first workspace to get started."
                  action={<Button variant="primary">New Workspace</Button>}
                />
              </div>
              <div className={styles.panel}>
                <ErrorState onRetry={() => showToast()} />
              </div>
              <div className={styles.panel}>
                <DailyLimitState resetTime="at 00:00 UTC" action={<Button variant="outline">See plans</Button>} />
              </div>
              <div className={styles.panel}>
                <DailyLimitState />
              </div>
            </div>
          </Section>
        </div>
      </AppShell>
      <ToastViewport
        toasts={toasts}
        onDismiss={(id) => setToasts((list) => list.filter((t) => t.id !== id))}
      />
    </>
  );
}
