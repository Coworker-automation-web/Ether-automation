import type { ReactNode } from 'react';
import { StateMessage, type HeadingLevel } from './StateMessage';

type DailyLimitStateProps = {
  heading?: string;
  text?: string;
  headingLevel?: HeadingLevel;
  /** Already-formatted reset time, e.g. "at 5:30 AM". Omitted when unknown. */
  resetTime?: string;
  /** Optional action slot, e.g. an upgrade or "Use another model" button. */
  action?: ReactNode;
};

export function DailyLimitState({
  heading = 'Daily limit reached',
  text = "You've used all of today's AI requests.",
  headingLevel,
  resetTime,
  action,
}: DailyLimitStateProps) {
  return (
    <StateMessage role="status" icon="clock" heading={heading} headingLevel={headingLevel} action={action}>
      {text}
      {resetTime ? ` Resets ${resetTime}.` : ''}
    </StateMessage>
  );
}
