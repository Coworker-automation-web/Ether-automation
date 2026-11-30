import styles from './HistoryShell.module.css';

type HistoryTabsProps = {
  tabs: readonly { id: string; label: string }[];
  /** Id of the active tab. */
  value: string;
  onChange: (id: string) => void;
  /** Accessible name of the filter group. */
  label?: string;
};

/** Filter row for the history list: one button per tab, the active one has aria-pressed. */
export function HistoryTabs({ tabs, value, onChange, label = 'Filter history' }: HistoryTabsProps) {
  return (
    <div role="group" aria-label={label} className={styles.tabs}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          className={styles.tab}
          aria-pressed={tab.id === value}
          onClick={() => onChange(tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
