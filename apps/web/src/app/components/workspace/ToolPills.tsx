import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Button } from '../Button';
import buttonStyles from '../Button.module.css';
import { Icon } from '../Icon';
import menu from './menu.module.css';
import styles from './ToolPills.module.css';
import type { OptionItem, ToolItem } from './types';

/** Id of the tool that opens the dropdown instead of being selectable. */
export const MORE_TOOL_ID = 'more';

type ToolPillsProps = {
  /** Pills in order. The tool with id "more" renders as a dropdown trigger. */
  tools: readonly ToolItem[];
  /** Id of the selected tool. */
  value: string;
  onChange: (id: string) => void;
  /** Items of the "More" menu. */
  moreItems?: readonly OptionItem[];
  onMoreSelect?: (id: string) => void;
};

export function ToolPills({ tools, value, onChange, moreItems = [], onMoreSelect }: ToolPillsProps) {
  return (
    <div role="group" aria-label="Tools" className={styles.pills}>
      {tools.map((tool) =>
        tool.id === MORE_TOOL_ID ? (
          <DropdownMenu.Root key={tool.id} modal={false}>
            <DropdownMenu.Trigger className={buttonStyles.outline}>
              <span>{tool.label}</span>
              <Icon name="chevron-down" className={styles.chevron} />
            </DropdownMenu.Trigger>
            <DropdownMenu.Content className={menu.content} align="start" sideOffset={8}>
              {moreItems.length === 0 ? (
                <DropdownMenu.Item className={menu.item} disabled>
                  Nothing here yet
                </DropdownMenu.Item>
              ) : (
                moreItems.map((item) => (
                  <DropdownMenu.Item
                    key={item.id}
                    className={menu.item}
                    onSelect={() => onMoreSelect?.(item.id)}
                  >
                    <Icon name={item.icon} />
                    {item.label}
                  </DropdownMenu.Item>
                ))
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        ) : (
          <Button
            key={tool.id}
            variant="outline"
            icon={tool.icon}
            iconPosition="before"
            active={tool.id === value}
            onClick={() => onChange(tool.id)}
          >
            {tool.label}
          </Button>
        ),
      )}
    </div>
  );
}
