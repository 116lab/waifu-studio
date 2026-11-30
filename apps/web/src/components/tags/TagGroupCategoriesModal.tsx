import { Badge, Button, Group, Modal, Stack, Switch, Text, ThemeIcon } from "@mantine/core";
import type { TagGroup } from "../../api/client";
import { categoriesForGroups } from "./TagGroupFilters";
import { useI18n } from "../../i18n";
import { categoryColor, categoryKey, categoryLabel, categoryName, STANDARD_CATEGORIES, type CategoryNamer } from "./tagGroupCategories";

export function knownCategories(groups: TagGroup[]) {
  const categories = new Map(STANDARD_CATEGORIES.map((category) => [categoryKey(category.value), { ...category }]));
  for (const option of categoriesForGroups(groups)) {
    if (!categories.has(option.key)) {
      categories.set(option.key, { value: option.value, label: categoryLabel(option.value), color: categoryColor(option.value) });
    }
  }
  return [...categories.values()];
}

export function TagGroupCategoriesModal({
  opened,
  groups,
  onClose,
  isPickOne,
  onPickOneChange,
  onMove,
  nameOf,
}: {
  opened: boolean;
  groups: TagGroup[];
  onClose: () => void;
  isPickOne: (category: string) => boolean;
  onPickOneChange: (category: string, value: boolean) => void;
  onMove: (category: string) => void;
  /** The names the selector gives categories, unique among those in use. */
  nameOf?: CategoryNamer;
}) {
  const { t } = useI18n();
  const shownCategory = nameOf ?? ((value: string) => categoryName(value, t));
  const inUse = categoriesForGroups(groups);
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={t("tagGroups.categories.title")}
      size="md"
      closeButtonProps={{ "aria-label": t("tagGroups.categories.close") }}
      classNames={{ root: "generate-panel__touch-targets" }}
      styles={{ body: { maxHeight: "70vh", overflowY: "auto" } }}
    >
      <Stack gap="sm">
        {knownCategories(groups).map((category) => {
          const key = categoryKey(category.value);
          const counts = groups.filter((group) => categoryKey(group.category) === key);
          return (
            <Group key={key} justify="space-between" align="center" wrap="nowrap" p="xs" style={{ border: "1px solid var(--mantine-color-default-border)", borderRadius: "var(--mantine-radius-sm)" }}>
              <Stack gap={4} style={{ minWidth: 0 }}>
                <Group gap="xs" wrap="nowrap">
                  <ThemeIcon size={10} radius="xl" color={categoryColor(category.value)} />
                  <Text fw={600} size="sm">{shownCategory(category.value)}</Text>
                </Group>
                <Group gap="xs">
                  <Badge size="xs" variant="light" color="violet">{t("tagGroups.categories.style", { count: counts.filter((group) => group.kind === "style").length })}</Badge>
                  <Badge size="xs" variant="light" color="red">{t("tagGroups.categories.negative", { count: counts.filter((group) => group.kind === "negative").length })}</Badge>
                </Group>
                <Switch
                  size="xs"
                  label={t("tagGroups.categories.pickOne")}
                  checked={isPickOne(category.value)}
                  onChange={(event) => onPickOneChange(category.value, event.currentTarget.checked)}
                  data-testid={`pick-one-${key}`}
                />
                <Text size="xs" c="dimmed">{t("tagGroups.categories.packRule")}</Text>
              </Stack>
              {inUse.some((item) => item.key === key) && (
                <Button size="compact-xs" variant="light" onClick={() => onMove(category.value)} data-testid={`btn-move-category-${key}`}>
                  {t("tagGroups.categories.move")}
                </Button>
              )}
            </Group>
          );
        })}
      </Stack>
    </Modal>
  );
}
