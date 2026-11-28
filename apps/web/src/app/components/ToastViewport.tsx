import * as Toast from '@radix-ui/react-toast';
import { Icon } from './Icon';
import styles from './Toast.module.css';

export type ToastMessage = {
  id: number | string;
  /** Plain text only; it is rendered as a React text node. */
  message: string;
};

type ToastViewportProps = {
  toasts: readonly ToastMessage[];
  /** Called when a toast times out or is swiped away; remove it from `toasts`. */
  onDismiss: (id: ToastMessage['id']) => void;
  /** Milliseconds each toast stays visible. */
  duration?: number;
  /** Accessible name of the notifications region. */
  label?: string;
};

/**
 * Presentational toast stack. The state (`toasts`, adding and removing) belongs to the caller,
 * e.g. the `useToast` hook from lib.
 */
export function ToastViewport({
  toasts,
  onDismiss,
  duration = 2600,
  label = 'Notifications',
}: ToastViewportProps) {
  return (
    <Toast.Provider label={label} duration={duration} swipeDirection="right">
      {toasts.map((toast) => (
        <Toast.Root
          key={toast.id}
          type="background"
          className={styles.toast}
          onOpenChange={(open) => {
            if (!open) onDismiss(toast.id);
          }}
        >
          <Icon name="sparkle" />
          <Toast.Description asChild>
            <span>{toast.message}</span>
          </Toast.Description>
        </Toast.Root>
      ))}
      <Toast.Viewport className={styles.viewport} />
    </Toast.Provider>
  );
}
