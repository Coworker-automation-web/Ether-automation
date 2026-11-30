import { useRef, type ChangeEvent, type ComponentProps } from 'react';
import { Button } from '../Button';
import { AgentMenu } from './AgentMenu';
import { GenerateButton } from './GenerateButton';
import { WebToggle } from './WebToggle';
import styles from './BottomBar.module.css';

type BottomBarProps = {
  /** Called with the chosen files; the input is reset so the same file can be picked again. */
  onFiles: (files: File[]) => void;
  /** Value of the file input's `accept` attribute. */
  accept?: string;
  attachDisabled?: boolean;
  agent: ComponentProps<typeof AgentMenu>;
  web: ComponentProps<typeof WebToggle>;
  generate: ComponentProps<typeof GenerateButton>;
};

export function BottomBar({ onFiles, accept, attachDisabled, agent, web, generate }: BottomBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  const handleChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length > 0) onFiles(files);
  };

  return (
    <div className={styles.bar}>
      <div className={styles.left}>
        <input
          ref={inputRef}
          type="file"
          hidden
          accept={accept}
          tabIndex={-1}
          onChange={handleChange}
        />
        <Button
          variant="circle"
          icon="plus"
          label="Add attachment"
          disabled={attachDisabled}
          onClick={() => inputRef.current?.click()}
        />
        <AgentMenu {...agent} />
        <WebToggle {...web} />
      </div>
      <GenerateButton {...generate} />
    </div>
  );
}
