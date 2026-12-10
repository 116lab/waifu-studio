import { Fragment, useState, type KeyboardEvent } from "react";
import { Menu, UnstyledButton } from "@mantine/core";
import { IconDots } from "@tabler/icons-react";

/** One entry of a tile's More actions menu; a view adds the entries that apply to its tiles. */
export interface GalleryTileAction {
  key: string;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** Drawn in red, as the selection bar draws the same action. */
  danger?: boolean;
  /** Starts a group of entries, after a divider. */
  divider?: boolean;
}

/**
 * A tile's More actions button and its menu, a sibling of the tile's checkbox and open button.
 * The menu renders in a portal, so it is never inside the tile and is not cut by the grid.
 */
export default function GalleryTileMenu({ label, actions, onOpen }: { label: string; actions: GalleryTileAction[]; onOpen?: () => void }) {
  const [opened, setOpened] = useState(false);
  // While the menu is open, Escape on its button closes it, as Escape inside it does, and neither
  // Escape nor Ctrl/⌘+A goes on to the gallery, which would clear the selection or select every tile.
  // Keys inside the menu are left alone: the gallery ignores what comes through the portal.
  function handleTargetKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (!opened) return;
    if (event.key === "Escape") {
      event.stopPropagation();
      setOpened(false);
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.stopPropagation();
    }
  }
  return <Menu opened={opened} onChange={value => {
    setOpened(value);
    if (value) onOpen?.();
  }} position="bottom-end" withinPortal transitionProps={{ duration: 0 }}>
    <Menu.Target>
      <UnstyledButton className="gallery-tile-menu" aria-label={label} onKeyDown={handleTargetKeyDown}>
        <IconDots size={18} aria-hidden="true" />
      </UnstyledButton>
    </Menu.Target>
    <Menu.Dropdown>
      {actions.map(action => <Fragment key={action.key}>
        {action.divider && <Menu.Divider />}
        <Menu.Item disabled={action.disabled} color={action.danger ? "red" : undefined} onClick={action.onClick}>{action.label}</Menu.Item>
      </Fragment>)}
    </Menu.Dropdown>
  </Menu>;
}
