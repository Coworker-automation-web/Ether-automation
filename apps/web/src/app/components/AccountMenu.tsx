import { QueryClientProvider } from '@tanstack/react-query';
import { lazy, Suspense, useState } from 'react';
import { ApiProvider } from '../lib/client/context';
import { appRuntime } from '../lib/app-runtime';
import { useMe } from '../lib/queries';
import { ConfigProvider } from '../lib/runtime';
import { safeHttpUrl } from '../lib/safe-url';
import theme from '../lib/theme.module.css';
import { Avatar } from './Avatar';
import topbar from './Topbar.module.css';

/** What the top bar shows before (and while) we know who is signed in: the static page's own avatar. */
const PLACEHOLDER_INITIALS = 'V';

// The dropdown (Radix menu, popper, focus handling) is heavy; it loads when the button is first reached for.
const loadPopup = () => import('./AccountMenuPopup');
const AccountMenuPopup = lazy(loadPopup);

function AccountButton({ placeholderInitials }: { placeholderInitials: string }) {
  const me = useMe();
  const [activated, setActivated] = useState(false);

  const user = me.data?.user;
  // Profile pictures come from Google. Only http(s) URLs are ever handed to <img>.
  const imageUrl = (user && safeHttpUrl(user.picture)) || undefined;
  const label = user ? `Account: ${user.name}` : 'Account';
  const avatar = me.isError ? (
    <Avatar />
  ) : (
    <Avatar imageUrl={imageUrl} {...(user ? { name: user.name } : { initials: placeholderInitials })} />
  );

  const plain = (
    <button
      type="button"
      className={topbar['account']}
      aria-label={label}
      // Start loading on intent, so the menu is usually ready by the time the click lands.
      onPointerEnter={() => void loadPopup()}
      onFocus={() => void loadPopup()}
      onClick={() => setActivated(true)}
    >
      {avatar}
    </button>
  );

  if (!activated) return plain;
  return (
    <Suspense fallback={plain}>
      <AccountMenuPopup label={label} defaultOpen {...(user ? { user: { name: user.name, email: user.email } } : {})}>
        {avatar}
      </AccountMenuPopup>
    </Suspense>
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
            <AccountButton placeholderInitials={placeholderInitials} />
          </QueryClientProvider>
        </ApiProvider>
      </ConfigProvider>
    </div>
  );
}
