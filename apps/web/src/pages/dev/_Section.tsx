import type { ReactNode } from 'react';
import styles from './_Gallery.module.css';

/** Titled block of the dev gallery. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = `h-${title.replace(/\W+/g, '-')}`;
  return (
    <section className={styles.section} aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

/** Small caption above one demo variant. */
export function Caption({ children }: { children: ReactNode }) {
  return <p className={styles.caption}>{children}</p>;
}
