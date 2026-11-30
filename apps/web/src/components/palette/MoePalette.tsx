import { useId, useMemo, useState } from "react";
import {
  Badge,
  Button,
  Collapse,
  Group,
  Paper,
  SegmentedControl,
  Stack,
  Tabs,
  Text,
  TextInput,
} from "@mantine/core";
import { IconX } from "@tabler/icons-react";
import { useI18n } from "../../i18n";
import {
  MOE_CATEGORIES,
  MOE_GROUPS,
  allMoeTags,
  categoryTags,
  type MoeCategory,
  type MoeSection,
  type MoeTag,
  cleanTagToken,
  parsePromptTags,
  toggleMoeTag,
} from "./moeAttributes";

export type MoePaletteProps = {
  prompt: string;
  onChange: (prompt: string) => void;
  categories?: MoeCategory[];
  embedded?: boolean;
};

export function countActiveMoeAttributes(
  prompt: string,
  categories: readonly MoeCategory[] = MOE_CATEGORIES,
): number {
  const activeTokens = new Set(parsePromptTags(prompt).map(cleanTagToken));
  const allTags = new Set(allMoeTags(categories).map((tag) => tag.tag.toLowerCase()));
  return Array.from(activeTokens).filter((token) => allTags.has(token)).length;
}

type SearchMatch = {
  category: MoeCategory;
  section: MoeSection;
  tags: MoeTag[];
};

export function MoePalette({
  prompt,
  onChange,
  categories = MOE_CATEGORIES,
  embedded = false,
}: MoePaletteProps) {
  const { locale, t } = useI18n();
  const panelId = useId();
  const defaultGroup = MOE_GROUPS[0]?.id ?? "";
  const firstGroupCategory = categories.find((category) => category.group === defaultGroup) ?? categories[0];
  const [opened, setOpened] = useState(false);
  const [activeGroup, setActiveGroup] = useState(defaultGroup || firstGroupCategory?.group || "");
  const [activeTab, setActiveTab] = useState<string | null>(firstGroupCategory?.id ?? null);
  const [filter, setFilter] = useState("");
  const [sectionOpenOverrides, setSectionOpenOverrides] = useState<Record<string, boolean>>({});

  const activeTokens = useMemo(
    () => new Set(parsePromptTags(prompt).map(cleanTagToken)),
    [prompt],
  );
  const activeCount = useMemo(
    () => countActiveMoeAttributes(prompt, categories),
    [prompt, categories],
  );
  const tags = useMemo(() => allMoeTags(categories), [categories]);
  const selectedTags = useMemo(() => {
    const byTag = new Map(tags.map((tag) => [tag.tag.toLowerCase(), tag]));
    const seen = new Set<string>();
    return parsePromptTags(prompt).flatMap((token) => {
      const normalized = cleanTagToken(token);
      const tag = byTag.get(normalized);
      if (!tag || seen.has(normalized)) return [];
      seen.add(normalized);
      return [tag];
    });
  }, [prompt, tags]);

  const query = filter.trim().toLocaleLowerCase();
  const searchMatches = useMemo<SearchMatch[]>(() => {
    if (!query) return [];
    return categories.flatMap((category) => category.sections.flatMap((section) => {
      const matchingTags = section.tags.filter((tag) =>
        tag.tag.toLocaleLowerCase().includes(query) || t(tag.labelKey).toLocaleLowerCase().includes(query),
      );
      return matchingTags.length > 0 ? [{ category, section, tags: matchingTags }] : [];
    }));
  }, [categories, query, t]);

  const groupCategories = categories.filter((category) => category.group === activeGroup);
  const activeCategory = groupCategories.find((category) => category.id === activeTab) ?? groupCategories[0];

  const handleTagClick = (tag: MoeTag, sectionId: string) => {
    setSectionOpenOverrides((current) => ({ ...current, [sectionId]: true }));
    onChange(toggleMoeTag(prompt, tag, categories));
  };

  const clearTags = (tagsToClear: readonly MoeTag[]) => {
    const removed = new Set(tagsToClear.map((tag) => tag.tag.toLowerCase()));
    onChange(parsePromptTags(prompt)
      .filter((token) => !removed.has(cleanTagToken(token)))
      .join(", "));
  };

  const handleClearCategory = (category: MoeCategory) => clearTags(categoryTags(category));
  const handleClearSection = (section: MoeSection) => clearTags(section.tags);

  const changeGroup = (groupId: string) => {
    setActiveGroup(groupId);
    setActiveTab(categories.find((category) => category.group === groupId)?.id ?? null);
  };

  const setAllSectionsOpen = (isOpen: boolean) => {
    if (!activeCategory) return;
    setSectionOpenOverrides((current) => ({
      ...current,
      ...Object.fromEntries(activeCategory.sections.map((section) => [section.id, isOpen])),
    }));
  };

  // A translated label is followed by the tag it writes, so the prompt tag can be learned; an
  // English label is a short form of that tag and is shown alone, as before.
  const showOriginalTag = locale !== "en";

  const renderTagButton = (tag: MoeTag, sectionId: string) => {
    const active = activeTokens.has(tag.tag.toLowerCase());
    return (
      <Button
        key={tag.tag}
        size="compact-xs"
        variant={active ? "filled" : "outline"}
        color={active ? "violet" : "gray"}
        onClick={() => handleTagClick(tag, sectionId)}
        data-testid={`tag-btn-${tag.tag.replace(/\s+/g, "-")}`}
        aria-pressed={active}
      >
        {t(tag.labelKey)}
        {showOriginalTag && (
          <>
            {/* A space, not only a margin, so the accessible name reads "label tag". */}
            {" "}
            <Text span size="10px" fw={400} ml={2} c={active ? undefined : "dimmed"} data-testid={`tag-original-${tag.tag.replace(/\s+/g, "-")}`}>
              {tag.tag}
            </Text>
          </>
        )}
      </Button>
    );
  };

  return (
    <Stack gap="xs" data-testid="moe-palette">
      {!embedded && <Group justify="space-between" align="center">
        <Button
          variant="subtle"
          size="xs"
          onClick={() => setOpened((value) => !value)}
          aria-expanded={opened}
          aria-controls={panelId}
          data-testid="moe-palette-toggle"
        >
          {opened ? t("palette.hide") : t("palette.show")}{" "}
          <span aria-hidden="true">{opened ? "▲" : "▼"}</span>
        </Button>
        <span
          style={{
            position: "absolute",
            width: 1,
            height: 1,
            padding: 0,
            margin: -1,
            overflow: "hidden",
            clip: "rect(0, 0, 0, 0)",
            border: 0,
          }}
          aria-live="polite"
        >
          {activeCount > 0 ? t("palette.liveCount", { count: activeCount }) : t("palette.liveNone")}
        </span>
        {activeCount > 0 && (
          <Badge size="sm" variant="light" color="violet" data-testid="active-tags-count">
            {t("palette.activeCount", { count: activeCount })}
          </Badge>
        )}
      </Group>}

      {(embedded || opened) && (
        <Paper id={panelId} withBorder p="xs" radius="md">
          <Stack gap="xs">
            <TextInput
              value={filter}
              onChange={(event) => setFilter(event.currentTarget.value)}
              aria-label={t("palette.filter")}
              placeholder={t("palette.filter")}
              data-testid="moe-filter"
              rightSection={filter ? (
                <Button
                  type="button"
                  variant="subtle"
                  size="compact-xs"
                  aria-label={t("palette.clearFilter")}
                  data-testid="clear-tag-filter"
                  onClick={() => setFilter("")}
                >
                  ×
                </Button>
              ) : null}
              rightSectionPointerEvents="auto"
            />

            {selectedTags.length > 0 && (
              <Stack gap={4}>
                <Text size="xs" fw={600}>{t("common.selected")}</Text>
                <Group gap="xs" wrap="wrap">
                  {selectedTags.map((tag) => (
                    <Button
                      key={tag.tag}
                      size="compact-xs"
                      variant="light"
                      color="violet"
                      data-testid={`selected-${tag.tag.replace(/\s+/g, "-")}`}
                      aria-label={t("palette.removeTag", { tag: tag.tag })}
                      rightSection={<IconX size={12} aria-hidden="true" />}
                      onClick={() => onChange(toggleMoeTag(prompt, tag, categories))}
                    >
                      {tag.tag}
                    </Button>
                  ))}
                </Group>
              </Stack>
            )}

            {query ? (
              searchMatches.length > 0 ? (
                <Stack gap="sm" data-testid="moe-search-results">
                  {searchMatches.map(({ category, section, tags: matchingTags }) => (
                    <Stack key={`${category.id}-${section.id}`} gap={4}>
                      <Text size="sm" fw={600}>{t("palette.searchHeading", { category: t(category.nameKey), section: t(section.nameKey) })}</Text>
                      <Group gap="xs" wrap="wrap">{matchingTags.map((tag) => renderTagButton(tag, section.id))}</Group>
                    </Stack>
                  ))}
                </Stack>
              ) : (
                <Text size="sm" data-testid="moe-no-results">{t("palette.noResults")}</Text>
              )
            ) : (
              <>
                <SegmentedControl
                  value={activeGroup}
                  onChange={changeGroup}
                  fullWidth
                  data-testid="group-control"
                  data={MOE_GROUPS.map((group) => ({
                    value: group.id,
                    label: <span data-testid={`group-${group.id}`}>{t(group.nameKey)}</span>,
                  }))}
                />

                <Tabs value={activeCategory?.id ?? null} onChange={setActiveTab} variant="pills">
                  <Tabs.List mb="xs" style={{ flexWrap: "wrap" }}>
                    {groupCategories.map((category) => (
                      <Tabs.Tab key={category.id} value={category.id} data-testid={`tab-${category.id}`}>
                        {t(category.nameKey)}
                      </Tabs.Tab>
                    ))}
                  </Tabs.List>

                  {groupCategories.map((category) => {
                    const categoryActiveCount = categoryTags(category)
                      .filter((tag) => activeTokens.has(tag.tag.toLowerCase())).length;
                    return (
                      <Tabs.Panel key={category.id} value={category.id}>
                        <Stack gap="xs">
                          {category.noteKey && (
                            <Text c="dimmed" size="xs" data-testid={`category-note-${category.id}`}>
                              {t(category.noteKey)}
                            </Text>
                          )}
                          <Group justify="space-between" gap="xs" wrap="wrap">
                            <Group gap="xs">
                              <Button variant="subtle" size="compact-xs" onClick={() => setAllSectionsOpen(true)} data-testid="expand-all">
                                {t("common.expandAll")}
                              </Button>
                              <Button variant="subtle" size="compact-xs" onClick={() => setAllSectionsOpen(false)} data-testid="collapse-all">
                                {t("common.collapseAll")}
                              </Button>
                            </Group>
                            {categoryActiveCount > 0 && (
                              <Button
                                variant="subtle"
                                size="compact-xs"
                                color="gray"
                                onClick={() => handleClearCategory(category)}
                                data-testid={`clear-${category.id}`}
                              >
                                {t("palette.clearCategory")}
                              </Button>
                            )}
                          </Group>

                          {category.sections.map((section, index) => {
                            const sectionActiveCount = section.tags
                              .filter((tag) => activeTokens.has(tag.tag.toLowerCase())).length;
                            const defaultOpen = index === 0 || sectionActiveCount > 0;
                            const isOpen = sectionOpenOverrides[section.id] ?? defaultOpen;
                            const sectionBodyId = `section-body-${section.id}`;
                            return (
                              <Paper key={section.id} withBorder p="xs" radius="sm">
                                <Stack gap="xs">
                                  <Button
                                    variant="subtle"
                                    color="dark"
                                    fullWidth
                                    justify="space-between"
                                    rightSection={<span aria-hidden="true">{isOpen ? "−" : "+"}</span>}
                                    aria-expanded={isOpen}
                                    aria-controls={sectionBodyId}
                                    data-testid={`section-toggle-${section.id}`}
                                    onClick={() => setSectionOpenOverrides((current) => ({
                                      ...current,
                                      [section.id]: !isOpen,
                                    }))}
                                  >
                                    {sectionActiveCount > 0
                                      ? t("palette.sectionCount", { section: t(section.nameKey), count: sectionActiveCount })
                                      : t(section.nameKey)}
                                  </Button>
                                  <div id={sectionBodyId}>
                                    <Collapse expanded={isOpen} transitionDuration={0}>
                                      <Stack gap="xs" pt="xs">
                                        {section.noteKey && <Text c="dimmed" size="xs" data-testid={`section-note-${section.id}`}>{t(section.noteKey)}</Text>}
                                        <Group gap="xs" wrap="wrap">{section.tags.map((tag) => renderTagButton(tag, section.id))}</Group>
                                        {sectionActiveCount > 0 && (
                                          <Group justify="flex-end">
                                            <Button
                                              variant="subtle"
                                              size="compact-xs"
                                              color="gray"
                                              onClick={() => handleClearSection(section)}
                                              data-testid={`clear-section-${section.id}`}
                                            >
                                              {t("palette.clearSection")}
                                            </Button>
                                          </Group>
                                        )}
                                      </Stack>
                                    </Collapse>
                                  </div>
                                </Stack>
                              </Paper>
                            );
                          })}
                        </Stack>
                      </Tabs.Panel>
                    );
                  })}
                </Tabs>
              </>
            )}
          </Stack>
        </Paper>
      )}
    </Stack>
  );
}
