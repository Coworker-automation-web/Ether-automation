import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useState, type ReactNode } from 'react';
import { Icon } from './Icon';
import { Sidebar, type SidebarFooter, type SidebarNavItem } from './Sidebar';
import { Topbar, type TopbarProps } from './Topbar';
import styles from './AppShell.module.css';

type AppShellProps = {
  homeHref: string;
  navItems: SidebarNavItem[];
  footer: SidebarFooter;
  topbar: Omit<TopbarProps, 'renderMenuButton'>;
  /** Page content. */
  children: ReactNode;
};

/** Matches the sidebar's `max-width: 768px` rules. */
const DESKTOP_QUERY = '(min-width: 769px)';

/**
 * Sidebar + topbar + content slot. Above 768px the sidebar is fixed on the left; below it, the
 * topbar shows a menu button that opens the sidebar in a Radix Dialog drawer.
 */
export function AppShell({ homeHref, navItems, footer, topbar, children }: AppShellProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Leaving the small-screen layout while the drawer is open would strand a modal over the page.
  useEffect(() => {
    const query = window.matchMedia(DESKTOP_QUERY);
    const onChange = (e: MediaQueryListEvent): void => {
      if (e.matches) setDrawerOpen(false);
    };
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  const drawerItems = navItems.map((item) => ({
    ...item,
    onClick: () => {
      item.onClick?.();
      setDrawerOpen(false);
    },
  }));

  return (
    <Dialog.Root open={drawerOpen} onOpenChange={setDrawerOpen}>
      <div className={styles.container}>
        <Sidebar mode="desktop" homeHref={homeHref} items={navItems} footer={footer} />

        <div className={styles.main}>
          <Topbar
            {...topbar}
            renderMenuButton={(className) => (
              <Dialog.Trigger className={className} aria-label="Open menu">
                <Icon name="menu" />
              </Dialog.Trigger>
            )}
          />
          <main className={styles.content}>{children}</main>
        </div>
      </div>

      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content className={styles.drawer} aria-describedby={undefined}>
          <Dialog.Title className={styles.srOnly}>Navigation menu</Dialog.Title>
          <Dialog.Close className={styles.drawerClose} aria-label="Close menu">
            <Icon name="close" />
          </Dialog.Close>
          <Sidebar mode="drawer" homeHref={homeHref} items={drawerItems} footer={footer} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
