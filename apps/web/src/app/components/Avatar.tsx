import { useState } from 'react';
import styles from './Avatar.module.css';

type AvatarProps = {
  /** Profile image URL. Falls back to the initial when missing or when the image fails to load. */
  imageUrl?: string;
  /** Person's name: used for the image alt text and to derive the initial when none is given. */
  name?: string;
  /** One or two letters shown when there is no image. */
  initials?: string;
};

function initialFor(name: string | undefined, initials: string | undefined): string {
  if (initials) return initials;
  const first = name?.trim().charAt(0);
  return first ? first.toUpperCase() : '?';
}

export function Avatar({ imageUrl, name, initials }: AvatarProps) {
  // Remember which URL failed so a new URL gets a fresh attempt.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showImage = Boolean(imageUrl) && imageUrl !== failedUrl;

  return (
    <span className={styles.avatar}>
      {showImage ? (
        <img
          className={styles.image}
          src={imageUrl}
          alt={name ?? ''}
          referrerPolicy="no-referrer"
          onError={() => setFailedUrl(imageUrl ?? null)}
        />
      ) : (
        <span aria-hidden={name ? undefined : true}>{initialFor(name, initials)}</span>
      )}
    </span>
  );
}
