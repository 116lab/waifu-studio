import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { Badge, Button, Combobox, Group, MultiSelect, Stack, Text, TextInput, ThemeIcon, useCombobox } from "@mantine/core";
import { IconCheck } from "@tabler/icons-react";
import { useI18n } from "../../i18n";
import {
  categoryBadgeContrastStyle,
  categoryColor,
  categoryKey,
  categoryLabel,
  categoryName,
  compareCategories,
  type CategoryNamer,
} from "./tagGroupCategories";
import {
  entryGroupName,
  entryName,
  filterPromptEntries,
  promptEntryKey,
  promptEntrySearchIndex,
  searchPromptEntries,
  type PromptEntry,
} from "./promptPackEntries";

// Muted by opacity rather than a grey, so it stays readable on the highlighted option.
const MUTED = { minWidth: 0, opacity: 0.7 } as const;

/** The most options the search lists at once; more matches ask for a longer query. */
const SEARCH_OPTION_LIMIT = 50;

/**
 * Finds an entry of either kind by its key or label and toggles it through `onChoose`. Its query is
 * its own, apart from the tree's filter, and an empty query lists nothing.
 */
export function TagGroupSearch({
  entries,
  selectedIds,
  onChoose,
  nameOf,
}: {
  entries: PromptEntry[];
  selectedIds: string[];
  onChoose: (entry: PromptEntry) => void;
  /** The names the selector gives categories, unique among those in use. */
  nameOf?: CategoryNamer;
}) {
  const { t } = useI18n();
  const shownCategory = nameOf ?? ((value: string) => categoryName(value, t));
  const [query, setQuery] = useState("");
  const combobox = useCombobox({ onDropdownClose: () => combobox.resetSelectedOption() });
  const index = useMemo(() => promptEntrySearchIndex(entries), [entries]);
  const found = useMemo(() => searchPromptEntries(index, query, SEARCH_OPTION_LIMIT), [index, query]);
  const hasQuery = query.trim().length > 0;
  const opened = combobox.dropdownOpened;
  // The id of the option Enter chooses, which the input names as its active descendant.
  const [markedId, setMarkedId] = useState<string | null>(null);

  // Whenever the list opens or its options change, the best match is marked for Enter. The store is
  // a new object on every render, so it stays out of the dependencies.
  useEffect(() => {
    setMarkedId(opened && hasQuery ? combobox.selectFirstOption() : null);
  }, [found, opened, hasQuery]);

  const open = () => { if (hasQuery) combobox.openDropdown(); };

  const choose = (id: string) => {
    const entry = entries.find((candidate) => candidate.id === id);
    if (entry === undefined) return;
    onChoose(entry);
    setQuery("");
    combobox.closeDropdown();
  };

  // The keys are handled here rather than by Mantine, which neither names the option it marks
  // itself nor keeps an empty search from opening.
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!opened) open();
      else setMarkedId(event.key === "ArrowDown" ? combobox.selectNextOption() : combobox.selectPreviousOption());
    } else if (event.key === "Enter" && opened && combobox.getSelectedOptionIndex() !== -1) {
      event.preventDefault();
      combobox.clickSelectedOption();
    } else if (event.key === "Escape" && opened) {
      combobox.closeDropdown();
    }
  };

  return (
    <Combobox store={combobox} onOptionSubmit={choose} transitionProps={{ duration: 0 }} position="bottom-start">
      <Combobox.Target withExpandedAttribute withKeyboardNavigation={false} aria-activedescendant={opened && markedId !== null ? markedId : undefined}>
        <TextInput
          aria-label={t("tagGroups.search.label")}
          placeholder={t("tagGroups.search.label")}
          data-testid="tag-group-search"
          value={query}
          onChange={(event) => {
            const next = event.currentTarget.value;
            setQuery(next);
            if (next.trim()) combobox.openDropdown();
            else combobox.closeDropdown();
          }}
          onKeyDown={onKeyDown}
          onFocus={open}
          onClick={open}
          onBlur={() => combobox.closeDropdown()}
        />
      </Combobox.Target>
      <Combobox.Dropdown hidden={!hasQuery} data-testid="tag-group-search-dropdown">
        <Combobox.Options aria-multiselectable="true" style={{ maxHeight: "min(22rem, 50dvh)", overflowY: "auto" }}>
          {found.entries.length === 0 ? (
            <Combobox.Empty>{t("tagGroups.search.none")}</Combobox.Empty>
          ) : found.entries.map((entry) => {
            const selected = selectedIds.includes(entry.id);
            const shown = entryName(entry);
            // The heading a query may have matched, when the option shows a label in its place.
            const heading = shown !== entry.name ? entry.name : "";
            const key = promptEntryKey(entry);
            const group = entryGroupName(entry);
            const color = categoryColor(entry.category);
            const highlighted = markedId === `tag-group-search-option-${entry.id}`;
            return (
              <Combobox.Option
                key={entry.id}
                id={`tag-group-search-option-${entry.id}`}
                value={entry.id}
                aria-selected={selected}
                data-category-highlighted={highlighted ? "" : undefined}
                title={[shown, heading, key, group].filter(Boolean).join("\n")}
                data-testid={`tag-group-search-option-${entry.id}`}
              >
                <Stack gap={2} style={{ minWidth: 0 }}>
                  <Group gap={4} wrap="wrap" style={{ minWidth: 0 }}>
                    {selected && <IconCheck size={14} stroke={3} aria-hidden="true" data-testid={`tag-group-search-check-${entry.id}`} />}
                    <Badge size="xs" color={entry.kind === "style" ? "violet" : "red"} style={{ maxWidth: "100%" }} data-testid="tag-group-search-kind">
                      {t(entry.kind === "style" ? "tagGroups.kind.style" : "tagGroups.kind.negative")}
                    </Badge>
                    <Badge
                      size="xs"
                      variant="outline"
                      color={color}
                      style={{
                        maxWidth: "100%",
                        ...categoryBadgeContrastStyle(color, "highlighted", highlighted),
                      }}
                      data-category-color={color}
                      data-testid="tag-group-search-category"
                    >
                      {shownCategory(entry.category)}
                    </Badge>
                    <Text size="sm" fw={500} style={{ minWidth: 0 }}>{shown}</Text>
                  </Group>
                  {(heading || key || group) && (
                    <Group gap={6} wrap="wrap" style={{ minWidth: 0 }}>
                      {heading && <Text size="xs" style={MUTED} data-testid="tag-group-search-heading">{heading}</Text>}
                      {key && <Text size="xs" ff="monospace" style={MUTED}>{key}</Text>}
                      {group && <Text size="xs" style={MUTED}>{group}</Text>}
                    </Group>
                  )}
                </Stack>
              </Combobox.Option>
            );
          })}
        </Combobox.Options>
        {found.total > found.entries.length && (
          <Combobox.Footer>
            <Text size="xs" c="dimmed" data-testid="tag-group-search-more">
              {t("tagGroups.search.more", { shown: found.entries.length, total: found.total })}
            </Text>
          </Combobox.Footer>
        )}
      </Combobox.Dropdown>
    </Combobox>
  );
}

export type CategoryOption = { key: string; value: string; label: string; count: number };

export function categoriesForGroups(groups: readonly Pick<PromptEntry, "category">[]): CategoryOption[] {
  const byKey = new Map<string, CategoryOption>();
  for (const group of groups) {
    const key = categoryKey(group.category);
    const current = byKey.get(key);
    if (current) current.count += 1;
    else byKey.set(key, { key, value: group.category, label: categoryLabel(group.category), count: 1 });
  }
  return [...byKey.values()].sort((a, b) => compareCategories(a.value, b.value));
}

export function TagGroupFilters({
  groups,
  text,
  onTextChange,
  categoryKeys,
  onCategoryKeysChange,
  nameOf,
}: {
  groups: PromptEntry[];
  text: string;
  onTextChange: (value: string) => void;
  categoryKeys: string[];
  onCategoryKeysChange: (keys: string[]) => void;
  /** The names the selector gives categories, unique among those in use. */
  nameOf?: CategoryNamer;
}) {
  const { t } = useI18n();
  const shownCategory = nameOf ?? ((value: string) => categoryName(value, t));
  const categories = categoriesForGroups(groups);
  const hasFilters = text.trim().length > 0 || categoryKeys.length > 0;
  return (
    <Stack gap={"xs"}>
      <Group align="flex-end" wrap="nowrap" gap="xs">
        <TextInput
          aria-label={t("tagGroups.filter")}
          data-testid="tag-group-filter"
          placeholder={t("tagGroups.filter")}
          value={text}
          onChange={(event) => onTextChange(event.currentTarget.value)}
          style={{ flex: 1, minWidth: 0 }}
        />
        <MultiSelect
          aria-label={t("tagGroups.form.category")}
          label={t("tagGroups.form.category")}
          data-testid="tag-group-category-filter"
          data={categories.map((option) => ({ value: option.key, label: t("tagGroups.categoryOption", { label: shownCategory(option.value), count: option.count }) }))}
          value={categoryKeys}
          onChange={onCategoryKeysChange}
          searchable
          clearable
          hidePickedOptions
          maxDropdownHeight={240}
          w={190}
          renderOption={({ option }) => {
            const category = categories.find((item) => item.key === option.value);
            return (
              <Group gap="xs" wrap="nowrap" data-testid={`category-filter-option-${category?.key ?? option.value}`}>
                <ThemeIcon size={9} radius="xl" color={category ? categoryColor(category.value) : "gray"} />
                <Text size="sm">{option.label}</Text>
              </Group>
            );
          }}
        />
      </Group>
      {hasFilters && (
        <Button
          variant="subtle"
          size="compact-xs"
          onClick={() => {
            onTextChange("");
            onCategoryKeysChange([]);
          }}
          data-testid="btn-clear-tag-group-filters"
        >
          {t("tagGroups.clearFilters")}
        </Button>
      )}
    </Stack>
  );
}

export function filterTagGroups(groups: PromptEntry[], text: string, categoryKeys: string[]): PromptEntry[] {
  return filterPromptEntries(groups, text, categoryKeys);
}
