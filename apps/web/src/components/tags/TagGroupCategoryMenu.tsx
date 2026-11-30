import { Button, Group, Menu, Text, ThemeIcon } from "@mantine/core";
import type { TagGroup } from "../../api/client";
import { knownCategories } from "./TagGroupCategoriesModal";
import { useI18n } from "../../i18n";
import { categoryColor, categoryKey, categoryName, type CategoryNamer } from "./tagGroupCategories";

export function TagGroupCategoryMenu({
  group,
  groups,
  disabled,
  onChoose,
  nameOf,
}: {
  group: TagGroup;
  groups: TagGroup[];
  disabled: boolean;
  onChoose: (category: string) => void;
  /** The names the selector gives categories, unique among those in use. */
  nameOf?: CategoryNamer;
}) {
  const { t } = useI18n();
  const shownCategory = nameOf ?? ((value: string) => categoryName(value, t));
  return (
    <Menu withinPortal>
      <Menu.Target>
        <Button size="compact-xs" variant="subtle" disabled={disabled} data-testid={`btn-change-category-${group.id}`}>
          {t("tagGroups.changeCategory")}
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        {knownCategories(groups).map((category) => (
          <Menu.Item
            key={category.value}
            disabled={categoryKey(category.value) === categoryKey(group.category)}
            onClick={() => onChoose(category.value)}
            data-testid={`change-category-${group.id}-${categoryKey(category.value)}`}
          >
            <Group gap="xs" wrap="nowrap">
              <ThemeIcon size={9} radius="xl" color={categoryColor(category.value)} />
              <Text size="sm">{shownCategory(category.value)}</Text>
            </Group>
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}
