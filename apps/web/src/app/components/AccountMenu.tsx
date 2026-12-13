import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiProvider, useApi } from '../lib/client/context';
import { appRuntime } from '../lib/app-runtime';
import { describeError } from '../lib/errors';
import { useMe } from '../lib/queries';
import { ConfigProvider } from '../lib/runtime';
import { signOut } from '../lib/session';
import theme from '../lib/theme.module.css';
import { safeHttpUrl } from '../lib/safe-url';
import { Avatar } from './Avatar';
import styles from './AccountMenu.module.css';
import topbar from './Topbar.module.css';
import menu from './workspace/menu.module.css';

/** What the top bar shows before (and while) we know who is signed in: the static page's own avatar. */
const PLACEHOLDER_INITIALS = 'V';

function AccountMenuInner({ placeholderInitials }: { placeholderInitials: string }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const user = me.data?.user;
  // Profile pictures come from Google. Only http(s) URLs are ever handed to <img>.
  const imageUrl = (user && safeHttpUrl(user.picture)) || undefined;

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
      setError(describeError(err).message);
      setPending(false);
    }
  };

  return (
    <DropdownMenu.Root onOpenChange={(open) => open && setError(null)}>
      <DropdownMenu.Trigger
        className={topbar['account']}
        aria-label={user ? `Account: ${user.name}` : 'Account'}
      >
        {me.isError ? (
          <Avatar />
        ) : (
          <Avatar
            imageUrl={imageUrl}
            {...(user ? { name: user.name } : { initials: placeholderInitials })}
          />
        )}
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

/**
 * The account button in the top bar, as its own island: Astro renders the top bar statically and
 * hydrates only this (`client:only`), with a static avatar as the fallback until it loads. It shares
 * the page's API client and query cache with the routes (see lib/app-runtime.ts).
 */
export default function AccountMenu({ placeholderInitials = PLACEHOLDER_INITIALS }: { placeholderInitials?: string }) {
  const [runtime] = useState(appRuntime);
  return (
    <div className={theme['theme']} style={{ display: 'contents' }}>
      <ConfigProvider config={runtime.config}>
        <ApiProvider api={runtime.api}>
          <QueryClientProvider client={runtime.queryClient}>
            <AccountMenuInner placeholderInitials={placeholderInitials} />
          </QueryClientProvider>
        </ApiProvider>
      </ConfigProvider>
    </div>
  );
}
