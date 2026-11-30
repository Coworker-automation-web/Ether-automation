import * as Tooltip from '@radix-ui/react-tooltip';
import { useId } from 'react';
import { Icon } from '../Icon';
import pill from './Pill.module.css';
import styles from './WebToggle.module.css';

type WebToggleProps = {
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
  disabled?: boolean;
  /** Shown in a tooltip (and announced) while `disabled`, e.g. "Web access is off for this workspace". */
  disabledReason?: string;
};

export function WebToggle({ enabled, onToggle, disabled = false, disabledReason }: WebToggleProps) {
  const reasonId = useId();
  const showReason = disabled && Boolean(disabledReason);

  // aria-disabled (not `disabled`) keeps the control focusable, so keyboard users can reach the tooltip.
  const button = (
    <button
      type="button"
      className={`${pill.pill} ${enabled ? pill.active : ''}`}
      aria-pressed={enabled}
      aria-disabled={disabled || undefined}
      aria-describedby={showReason ? reasonId : undefined}
      onClick={() => {
        if (!disabled) onToggle(!enabled);
      }}
    >
      {enabled ? <span className={pill.dot} /> : null}
      <Icon name="globe" />
      <span>Web Access</span>
    </button>
  );

  if (!showReason) return button;

  return (
    <Tooltip.Provider delayDuration={150}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>{button}</Tooltip.Trigger>
        <Tooltip.Content className={styles.tooltip} side="top" sideOffset={8}>
          {disabledReason}
        </Tooltip.Content>
      </Tooltip.Root>
      <span id={reasonId} className={styles.srOnly}>
        {disabledReason}
      </span>
    </Tooltip.Provider>
  );
}
