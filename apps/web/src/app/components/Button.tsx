import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import styles from './Button.module.css';

type CommonProps = {
  disabled?: boolean;
  onClick?: () => void;
};

type LabelledButtonProps = CommonProps & {
  variant: 'primary' | 'outline';
  children: ReactNode;
  /** Renders a link when set, a <button> otherwise. */
  href?: string;
  icon?: IconName;
  iconPosition?: 'before' | 'after';
  iconStrokeWidth?: number;
  /** Toggled/selected look (outline variant). Also exposed as aria-pressed on buttons. */
  active?: boolean;
  /** Dims the button and spins its icon; the button ignores pointer input. */
  loading?: boolean;
};

type CircleButtonProps = CommonProps & {
  variant: 'circle';
  icon: IconName;
  /** Accessible name: a circle button has no visible text. */
  label: string;
};

export type ButtonProps = LabelledButtonProps | CircleButtonProps;

export function Button(props: ButtonProps) {
  if (props.variant === 'circle') {
    return (
      <button
        type="button"
        className={styles.circle}
        aria-label={props.label}
        disabled={props.disabled}
        onClick={props.onClick}
      >
        <Icon name={props.icon} />
      </button>
    );
  }

  const {
    variant, children, href, icon, iconPosition = 'after', iconStrokeWidth,
    active, loading, disabled, onClick,
  } = props;

  const className = [styles[variant], active ? styles.active : '', loading ? styles.loading : '']
    .filter(Boolean)
    .join(' ');

  const iconEl = icon ? <Icon name={icon} strokeWidth={iconStrokeWidth} /> : null;
  const content = (
    <>
      {iconPosition === 'before' ? iconEl : null}
      <span>{children}</span>
      {iconPosition === 'after' ? iconEl : null}
    </>
  );

  if (href) {
    return (
      <a href={href} className={className} onClick={onClick}>
        {content}
      </a>
    );
  }
  return (
    <button
      type="button"
      className={className}
      aria-pressed={active}
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      onClick={onClick}
    >
      {content}
    </button>
  );
}
