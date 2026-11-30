import * as Dialog from '@radix-ui/react-dialog';
import type { ReactNode } from 'react';
import { Icon } from '../Icon';
import styles from './HistoryShell.module.css';
import { useMediaQuery } from './useMediaQuery';

type HistoryShellProps = {
  /** Panel title; also the accessible name of the panel and of the bottom sheet. */
  title: string;
  /** Header slot, next to the title (usually a <Badge>). */
  badge?: ReactNode;
  /** Tabs slot, e.g. <HistoryTabs>. */
  tabs?: ReactNode;
  /** List slot: <HistoryItemView> buttons or a state component. */
  list: ReactNode;
  /** Footer slot, e.g. <HistoryViewAll>. */
  footer?: ReactNode;
  /** Text of the floating button that opens the sheet on small screens. */
  openLabel?: string;
};

const SHEET_QUERY = '(max-width: 768px)';

/**
 * Right column on desktop. Below 768px the same content is a bottom sheet (Radix Dialog) that a
 * floating button opens.
 */
export function HistoryShell({
  title,
  badge,
  tabs,
  list,
  footer,
  openLabel = 'History',
}: HistoryShellProps) {
  const isSheet = useMediaQuery(SHEET_QUERY);

  const body = (
    <>
      {tabs}
      <div className={styles.list}>{list}</div>
      {footer ? <div className={styles.footer}>{footer}</div> : null}
    </>
  );

  if (!isSheet) {
    return (
      <aside className={styles.panel} aria-label={title}>
        <div className={styles.header}>
          <h2 className={styles.title}>{title}</h2>
          {badge}
        </div>
        {body}
      </aside>
    );
  }

  return (
    <Dialog.Root>
      <Dialog.Trigger className={styles.fab}>
        <Icon name="clock" />
        {openLabel}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content className={styles.sheet} aria-describedby={undefined}>
          <Dialog.Close className={styles.sheetClose} aria-label={`Close ${title}`}>
            <Icon name="close" />
          </Dialog.Close>
          <div className={styles.header}>
            <Dialog.Title asChild>
              <h2 className={styles.title}>{title}</h2>
            </Dialog.Title>
            {badge}
          </div>
          {body}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
