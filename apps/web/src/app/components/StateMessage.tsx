import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import styles from './StateMessage.module.css';

export type HeadingLevel = 2 | 3 | 4;

type StateMessageProps = {
  role: 'status' | 'alert';
  icon: IconName;
  heading: string;
  headingLevel?: HeadingLevel;
  children: ReactNode;
  /** Optional call-to-action area under the text. */
  action?: ReactNode;
};

/** Shared layout for EmptyState, ErrorState and DailyLimitState. */
export function StateMessage({ role, icon, heading, headingLevel = 3, children, action }: StateMessageProps) {
  const Heading = `h${headingLevel}` as const;
  return (
    <div className={styles.root} role={role}>
      <div className={styles.iconWrap}>
        <Icon name={icon} className={styles.icon} />
      </div>
      <Heading className={styles.heading}>{heading}</Heading>
      <p className={styles.text}>{children}</p>
      {action ? <div className={styles.actions}>{action}</div> : null}
    </div>
  );
}
