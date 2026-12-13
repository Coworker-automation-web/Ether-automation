import type { ReactNode } from 'react';
import { Avatar } from './Avatar';
import { Icon } from './Icon';
import styles from './Topbar.module.css';

export type TopbarProps = {
  searchPlaceholder?: string;
  /** Controlled search: pass both `searchValue` and `onSearchChange`. Omit both for an uncontrolled input. */
  searchValue?: string;
  onSearchChange?: (value: string) => void;
  /** Profile image URL; the initial is shown when missing or broken. */
  avatarUrl?: string;
  /** Person's name (image alt text, and the source of the initial if `initials` is not given). */
  name?: string;
  initials?: string;
  onNotificationsClick?: () => void;
  onAccountClick?: () => void;
  /**
   * Replaces the account button (for example with the account menu island). When given, `avatarUrl`,
   * `name`, `initials` and `onAccountClick` are not used.
   */
  account?: ReactNode;
  /**
   * Renders the mobile menu button (visible below 768px). Receives the class name to put on the
   * button; AppShell uses it to make the button the trigger of the navigation drawer.
   */
  renderMenuButton?: (className: string) => ReactNode;
};

export function Topbar({
  searchPlaceholder = 'Search anything...',
  searchValue,
  onSearchChange,
  avatarUrl,
  name,
  initials,
  onNotificationsClick,
  onAccountClick,
  account,
  renderMenuButton,
}: TopbarProps) {
  const controlled = searchValue !== undefined;
  return (
    <header className={styles.topbar}>
      {renderMenuButton ? renderMenuButton(`${styles.iconButton} ${styles.menuButton}`) : null}
      <div className={styles.search}>
        <Icon name="search" className={styles.searchIcon} />
        <input
          type="text"
          placeholder={searchPlaceholder}
          aria-label="Search"
          {...(controlled
            ? { value: searchValue, onChange: (e) => onSearchChange?.(e.target.value) }
            : {})}
        />
      </div>
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.iconButton}
          aria-label="Notifications"
          onClick={onNotificationsClick}
        >
          <Icon name="bell" />
        </button>
        {account ?? (
          <button
            type="button"
            className={styles.account}
            aria-label={name ? `Account: ${name}` : 'Account'}
            onClick={onAccountClick}
          >
            <Avatar imageUrl={avatarUrl} name={name} initials={initials} />
          </button>
        )}
      </div>
    </header>
  );
}
