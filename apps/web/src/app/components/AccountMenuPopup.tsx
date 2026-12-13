import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useApi } from '../lib/client/context';
import { describeError, errorText } from '../lib/errors';
import { signOut } from '../lib/session';
import styles from './AccountMenu.module.css';
import topbar from './Topbar.module.css';
import menu from './workspace/menu.module.css';

export type AccountMenuPopupProps = {
  /** Accessible name of the trigger button. */
  label: string;
  /** What the trigger shows (the avatar). */
  children: ReactNode;
  /** Shown at the top of the menu when known. */
  user?: { name: string; email: string };
  /** Opens straight away: this component loads on the first click of the plain button that stood in for it. */
  defaultOpen?: boolean;
};

/**
 * The account menu proper (Radix dropdown). It lives in its own chunk, loaded when the person first
 * reaches for the account button, so the dropdown's weight stays out of the app shell's budget.
 */
export default function AccountMenuPopup({ label, children, user, defaultOpen = false }: AccountMenuPopupProps) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (): Promise<void> => {
    setPending(true);
    setError(null);
    try {
      await signOut({
        logout: () => api.logout(),
        clearCache: () => queryClient.clear(),
        goToLogin: (path) => window.location.assign(path),
      });
    } catch (err) {
      setError(errorText(describeError(err)));
      setPending(false);
    }
  };

  return (
    <DropdownMenu.Root defaultOpen={defaultOpen} onOpenChange={(open) => open && setError(null)}>
      <DropdownMenu.Trigger className={topbar['account']} aria-label={label}>
        {children}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className={menu['content']} align="end" sideOffset={8}>
          {user ? (
            <DropdownMenu.Label className={styles['who']}>
              <div className={styles['name']}>{user.name}</div>
              <div className={styles['email']}>{user.email}</div>
            </DropdownMenu.Label>
          ) : null}
          <DropdownMenu.Item asChild className={menu['item']}>
            <a className={`${menu['item']} ${styles['link']}`} href="/app">
              Workspaces
            </a>
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className={menu['item']}
            disabled={pending}
            // Keep the menu open: a failure is reported inside it, and a success navigates away.
            onSelect={(event) => {
              event.preventDefault();
              void run();
            }}
          >
            {pending ? 'Signing out…' : 'Sign out'}
          </DropdownMenu.Item>
          {error ? (
            <div className={styles['error']} role="alert">
              {error}
            </div>
          ) : null}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
