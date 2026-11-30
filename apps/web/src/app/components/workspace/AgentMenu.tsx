import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Icon } from '../Icon';
import menu from './menu.module.css';
import pill from './Pill.module.css';
import type { OptionItem } from './types';

type AgentMenuProps = {
  /** Id of the selected option. */
  value: string;
  options: readonly OptionItem[];
  onChange: (id: string) => void;
};

/** Agent picker. Shows agent names only; the model behind each agent is not exposed. */
export function AgentMenu({ value, options, onChange }: AgentMenuProps) {
  const selected = options.find((o) => o.id === value) ?? options[0];
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger className={pill.pill} aria-label={`Agent: ${selected?.label ?? ''}`}>
        <Icon name="star" />
        <span>{selected?.label}</span>
        <Icon name="chevron-down" className={pill.chevron} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Content className={menu.content} side="top" align="start" sideOffset={8}>
        <DropdownMenu.RadioGroup value={value} onValueChange={onChange}>
          {options.map((option) => (
            <DropdownMenu.RadioItem key={option.id} value={option.id} className={menu.item}>
              <Icon name={option.icon} />
              {option.label}
            </DropdownMenu.RadioItem>
          ))}
        </DropdownMenu.RadioGroup>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}
