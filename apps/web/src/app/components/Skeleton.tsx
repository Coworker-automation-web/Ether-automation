import styles from './Skeleton.module.css';

type SkeletonProps = {
  /** `line` renders `lines` text-like bars, `block` a card-sized box, `circle` an avatar. */
  shape?: 'line' | 'block' | 'circle';
  /** Number of bars for the `line` shape. */
  lines?: number;
  /** Text announced to assistive tech while loading. */
  label?: string;
};

export function Skeleton({ shape = 'line', lines = 3, label = 'Loading' }: SkeletonProps) {
  const count = shape === 'line' ? Math.max(1, lines) : 1;
  return (
    <div className={styles.root} role="status" aria-busy="true">
      <span className={styles.srOnly}>{label}</span>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className={`${styles.shape} ${styles[shape]}`} aria-hidden="true" />
      ))}
    </div>
  );
}
