import { Icon, type IconName } from './Icon';
import styles from './Badge.module.css';

type BadgeProps = {
  /** Pill text, e.g. "Powered by Gemini". */
  label: string;
  /** Colour of the leading dot. */
  dotColor?: 'orange' | 'green';
  /** Optional trailing icon. */
  icon?: IconName;
  iconStrokeWidth?: number;
};

export function Badge({ label, dotColor = 'orange', icon, iconStrokeWidth }: BadgeProps) {
  return (
    <div className={styles.badge}>
      <span className={`${styles.dot} ${dotColor === 'orange' ? styles.dotOrange : styles.dotGreen}`} />
      <span>{label}</span>
      {icon ? <Icon name={icon} strokeWidth={iconStrokeWidth} className={styles.icon} /> : null}
    </div>
  );
}
