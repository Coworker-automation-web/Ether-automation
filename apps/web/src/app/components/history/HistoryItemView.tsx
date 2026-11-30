import { Icon } from '../Icon';
import styles from './HistoryItem.module.css';

type HistoryItemViewProps = {
  title: string;
  /** Secondary line, e.g. "Summarized • 2m ago". */
  meta: string;
  selected?: boolean;
  onSelect: () => void;
};

export function HistoryItemView({ title, meta, selected = false, onSelect }: HistoryItemViewProps) {
  return (
    <button
      type="button"
      className={`${styles.item} ${selected ? styles.selected : ''}`}
      aria-current={selected ? 'true' : undefined}
      onClick={onSelect}
    >
      <span className={styles.icon}>
        <Icon name="file-text" />
      </span>
      <span className={styles.content}>
        <span className={styles.title}>{title}</span>
        <span className={styles.meta}>{meta}</span>
      </span>
      <span className={styles.arrow}>
        <Icon name="chevron-right" />
      </span>
    </button>
  );
}
