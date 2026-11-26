import { Badge, Button, Group, Stack, Text, Tooltip } from "@mantine/core";
import { IconCheck } from "@tabler/icons-react";
import { useI18n } from "../../i18n";
import { categoryBadgeContrastStyle, categoryColor, categoryName, type CategoryNamer } from "./tagGroupCategories";
import { entryName, type PromptEntry } from "./promptPackEntries";

export function TagGroupButtons({
  groups,
  selectedIds,
  onToggle,
  kind,
  nameOf,
}: {
  groups: PromptEntry[];
  selectedIds: string[];
  onToggle: (group: PromptEntry) => void;
  kind: PromptEntry["kind"];
  /** The names the selector gives categories, unique among those in use. */
  nameOf?: CategoryNamer;
}) {
  const { t } = useI18n();
  const shownCategory = nameOf ?? ((value: string) => categoryName(value, t));
  return (
    <Group gap={6}>
      {groups.map((group) => {
        const selected = selectedIds.includes(group.id);
        const color = categoryColor(group.category);
        const shown = entryName(group);
        const tooltip = [
          shown !== group.name ? group.name : "",
          t(kind === "negative" ? "tagGroups.tooltip.negativeTags" : "tagGroups.tooltip.tags", { tags: group.tags.join(", ") }),
          group.description,
          group.source === "pack" ? t("tagGroups.tooltip.pack", { title: group.packTitle ?? "" }) : "",
        ].filter(Boolean).join("\n");
        const button = (
          <Tooltip key={group.id} label={tooltip} multiline withArrow position="top">
            <Button
              size="compact-xs"
              variant={selected ? "filled" : "light"}
              color={color}
              onClick={() => onToggle(group)}
              aria-pressed={selected}
              data-testid={`tag-group-${group.id}`}
              title={tooltip}
            >
              <Group gap={4} wrap="nowrap">
                {selected && <Text size="xs" fw={700} aria-hidden="true" data-testid={`tag-group-check-${group.id}`}><IconCheck size={12} stroke={3} /></Text>}
                <Badge
                  size="xs"
                  variant="outline"
                  color={color}
                  data-testid="tag-group-category-badge"
                  data-category-color={color}
                  style={{ flexShrink: 0, ...categoryBadgeContrastStyle(color, "selected", selected) }}
                >
                  {shownCategory(group.category)}
                </Badge>
                <Text size="xs" fw={500}>{shown}</Text>
                {group.source === "pack" && <Badge size="xs" variant="outline" color="gray" style={{ flexShrink: 0 }}>{t("tagGroups.packBadge")}</Badge>}
              </Group>
            </Button>
          </Tooltip>
        );
        if (!group.description) return button;
        // A described entry takes its own row, so the text belongs to this button even when labels repeat.
        return (
          <Stack key={group.id} gap={2} align="flex-start" w="100%" data-testid={`described-entry-${group.id}`}>
            {button}
            <Text size="xs" c="dimmed" style={{ whiteSpace: "pre-line" }} data-testid={`entry-description-${group.id}`}>{group.description}</Text>
          </Stack>
        );
      })}
    </Group>
  );
}
