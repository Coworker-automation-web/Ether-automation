import type { IconName } from '../Icon';

/** An entry of a pill row or menu: stable id, visible label, icon from the sprite. */
export type OptionItem = {
  id: string;
  label: string;
  icon: IconName;
};

/** A tool pill; the "more" tool has no icon (it shows a chevron). */
export type ToolItem = {
  id: string;
  label: string;
  icon?: IconName;
};
