import type { ReactNode } from 'react';
import type { IconName } from './Icon';
import { StateMessage, type HeadingLevel } from './StateMessage';

type EmptyStateProps = {
  heading: string;
  text: string;
  icon?: IconName;
  headingLevel?: HeadingLevel;
  /** Optional action, e.g. a <Button>. */
  action?: ReactNode;
};

export function EmptyState({ heading, text, icon = 'inbox', headingLevel, action }: EmptyStateProps) {
  return (
    <StateMessage role="status" icon={icon} heading={heading} headingLevel={headingLevel} action={action}>
      {text}
    </StateMessage>
  );
}
