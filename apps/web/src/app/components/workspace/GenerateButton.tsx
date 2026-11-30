import buttonStyles from '../Button.module.css';
import { Icon } from '../Icon';
import styles from './GenerateButton.module.css';

type GenerateButtonProps = {
  status: 'idle' | 'running';
  onClick: () => void;
  /** Called when the button is pressed while `status` is "running". */
  onCancel: () => void;
  /** Disables the idle button. A running generation can always be cancelled. */
  disabled?: boolean;
};

export function GenerateButton({ status, onClick, onCancel, disabled = false }: GenerateButtonProps) {
  const running = status === 'running';
  return (
    <>
      <button
        type="button"
        className={buttonStyles.primary}
        disabled={!running && disabled}
        aria-busy={running || undefined}
        onClick={running ? onCancel : onClick}
      >
        {running ? <span className={styles.spinner} aria-hidden="true" /> : <Icon name="play-fill" />}
        <span>{running ? 'Cancel' : 'Generate'}</span>
      </button>
      <span role="status" className={styles.srOnly}>
        {running ? 'Generating' : ''}
      </span>
    </>
  );
}
