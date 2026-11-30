import type { ReactNode } from 'react';
import styles from './WorkspaceHeader.module.css';

type WorkspaceHeaderProps = {
  /** Slot above the title, usually a <Badge>. */
  badge?: ReactNode;
  title: string;
  subtitle?: string;
  /** Heading level of the title. Use 1 when this is the page's main heading. */
  headingLevel?: 1 | 2 | 3;
};

export function WorkspaceHeader({ badge, title, subtitle, headingLevel = 1 }: WorkspaceHeaderProps) {
  const Heading = `h${headingLevel}` as const;
  return (
    <div className={styles.header}>
      {badge}
      <Heading className={styles.title}>{title}</Heading>
      {subtitle ? <p className={styles.subtitle}>{subtitle}</p> : null}
    </div>
  );
}
