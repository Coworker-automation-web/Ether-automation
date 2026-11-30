import { Icon } from '../Icon';
import styles from './HistoryShell.module.css';

type HistoryViewAllProps = {
  label?: string;
  onClick: () => void;
};

/** Footer button of the history panel. */
export function HistoryViewAll({ label = 'View All History', onClick }: HistoryViewAllProps) {
  return (
    <button type="button" className={styles.viewAll} onClick={onClick}>
      <span>{label}</span>
      <Icon name="arrow-right" />
    </button>
  );
}
