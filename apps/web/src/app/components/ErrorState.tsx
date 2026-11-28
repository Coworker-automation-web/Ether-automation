import type { HeadingLevel } from './StateMessage';
import { Button } from './Button';
import { StateMessage } from './StateMessage';

type ErrorStateProps = {
  heading?: string;
  text?: string;
  headingLevel?: HeadingLevel;
  /** Shows a "Try again" button when provided. */
  onRetry?: () => void;
  retryLabel?: string;
};

export function ErrorState({
  heading = 'Something went wrong',
  text = 'We could not load this. Please try again.',
  headingLevel,
  onRetry,
  retryLabel = 'Try again',
}: ErrorStateProps) {
  return (
    <StateMessage
      role="alert"
      icon="alert-circle"
      heading={heading}
      headingLevel={headingLevel}
      action={
        onRetry ? (
          <Button variant="outline" icon="refresh" iconPosition="before" onClick={onRetry}>
            {retryLabel}
          </Button>
        ) : undefined
      }
    >
      {text}
    </StateMessage>
  );
}
