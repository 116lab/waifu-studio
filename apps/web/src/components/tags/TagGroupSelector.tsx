import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import {
  Alert,
  Autocomplete,
  Badge,
  Button,
  Card,
  Collapse,
  Group,
  Loader,
  Modal,
  Paper,
  SegmentedControl,
  Stack,
  Tabs,
  Text,
  TextInput,
  Textarea,
} from "@mantine/core";
import { IconX } from "@tabler/icons-react";
import {
  ApiError,
  createTagGroup,
  deleteTagGroup,
  updateTagGroup,
  type CreateTagGroupRequest,
  type TagGroup,
  type TagGroupKind,
} from "../../api/client";
import { TagGroupButtons } from "./TagGroupButtons";
import { TagGroupCategoriesModal } from "./TagGroupCategoriesModal";
import { TagGroupCategoryMenu } from "./TagGroupCategoryMenu";
import { filterTagGroups, TagGroupFilters, TagGroupSearch } from "./TagGroupFilters";
import { TagGroupMoveDialog } from "./TagGroupMoveDialog";
import { formatNotice, useI18n, type Notice } from "../../i18n";
import { requestError } from "../requestError";
import { StatusBlock } from "../ui/StatusBlock";
import {
  categoryColor,
  categoryKey,
  categoryNamer,
  categoryTitle,
  compareCategories,
  resolveShownCategory,
  STANDARD_CATEGORIES,
} from "./tagGroupCategories";
import { usePickOneSettings } from "./usePickOneSettings";
import { loadPromptEntries } from "./loadPromptEntries";
export { appendTags } from "./appendTags";
import {
  databaseGroupEntry,
  deselectPromptEntry,
  entryDatabaseGroup,
  entryGroupName,
  entryName,
  promptEntryGroupKey,
  organizePromptEntries,
  selectPromptEntry,
  type PromptEntrySection,
  type LoadedPromptEntries,
  type PromptEntry,
} from "./promptPackEntries";

/**
 * A failed tag group request as requestError shows it, with a translated note after a
 * duplicate-name error, or a translated fallback when the error has nothing to show.
 */
export function tagGroupError(error: unknown): Notice {
  const message = requestError(error, "tagGroups.requestFailed");
  return error instanceof ApiError && error.code === "tag_group_name_conflict"
    ? { key: "tagGroups.error.duplicate", params: { message } }
    : message;
}

// Example tags stay as they are written in every language.
const TAGS_EXAMPLE = "cinematic lighting, soft glow";

export type TagGroupSelectorProps = {
  selectedIds: string[];
  onSelectedIdsChange: (ids: string[]) => void;
  onGroupsChange?: (groups: TagGroup[]) => void;
  onEntriesChange?: (entries: PromptEntry[]) => void;
  initialGroups?: TagGroup[];
  initialEntries?: PromptEntry[];
  loadGroups?: () => Promise<TagGroup[]>;
  loadEntries?: () => Promise<LoadedPromptEntries>;
  initialPackWarning?: Notice | null;
  defaultOpened?: boolean;
  embedded?: boolean;
};

export function TagGroupSelector({
  selectedIds,
  onSelectedIdsChange,
  onGroupsChange,
  onEntriesChange,
  initialGroups,
  initialEntries,
  loadGroups,
  loadEntries,
  initialPackWarning = null,
  defaultOpened = false,
  embedded = false,
}: TagGroupSelectorProps) {
  const { t } = useI18n();
  const [entries, setEntries] = useState<PromptEntry[]>(initialEntries ?? (initialGroups ?? []).map(databaseGroupEntry));
  const [loading, setLoading] = useState(false);
  const [selectorOpened, setSelectorOpened] = useState(defaultOpened);
  const [manageOpened, setManageOpened] = useState(false);
  const [categoriesOpened, setCategoriesOpened] = useState(false);
  const [moveCategory, setMoveCategory] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<Notice | null>(null);
  // Whether the error shown is a failed load of the groups, which Retry asks for again.
  const [errorIsLoad, setErrorIsLoad] = useState(false);
  const [packWarning, setPackWarning] = useState<Notice | null>(initialPackWarning);
  const [packWarningDismissed, setPackWarningDismissed] = useState(false);
  const hasLoaded = useRef(initialEntries !== undefined || initialGroups !== undefined);
  const pickOne = usePickOneSettings();

  useEffect(() => {
    if (initialEntries !== undefined || initialGroups !== undefined) {
      setEntries(initialEntries ?? (initialGroups ?? []).map(databaseGroupEntry));
      hasLoaded.current = true;
    }
  }, [initialEntries, initialGroups]);

  useEffect(() => {
    setPackWarning(initialPackWarning);
    setPackWarningDismissed(false);
  }, [initialPackWarning]);

  const [activeKind, setActiveKind] = useState<TagGroupKind>("style");
  const [filterText, setFilterText] = useState("");
  const [categoryFilters, setCategoryFilters] = useState<Record<TagGroupKind, string[]>>({ style: [], negative: [] });
  const [openEntryGroups, setOpenEntryGroups] = useState<Record<string, boolean>>({});
  const [openCategories, setOpenCategories] = useState<Record<string, boolean>>({});
  const [formName, setFormName] = useState("");
  const [formGroup, setFormGroup] = useState("");
  const [formDescription, setFormDescription] = useState("");
  const [formKind, setFormKind] = useState<TagGroupKind>("style");
  // The category saved while the field is untouched: the edited group's stored one, or general.
  const [formCategoryStored, setFormCategoryStored] = useState("general");
  // What the user typed or picked in the field, or null while it shows the stored category.
  const [formCategoryInput, setFormCategoryInput] = useState<string | null>(null);
  const [formTags, setFormTags] = useState("");
  const [formSubmitting, setFormSubmitting] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formError, setFormError] = useState<Notice | null>(null);
  const [deletingGroup, setDeletingGroup] = useState<TagGroup | null>(null);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const [deleteError, setDeleteError] = useState<Notice | null>(null);
  const [changingCategoryIds, setChangingCategoryIds] = useState<Set<string>>(() => new Set());
  const [moving, setMoving] = useState(false);
  const [moveAttempted, setMoveAttempted] = useState(false);
  const [moveTotal, setMoveTotal] = useState(0);
  const [moveSuccess, setMoveSuccess] = useState(0);
  const [moveFailures, setMoveFailures] = useState<TagGroup[]>([]);

  const reloadGroups = useCallback(async () => {
    try {
      setLoading(true);
      const loaded = loadEntries
        ? await loadEntries()
        : loadGroups
          ? { entries: (await loadGroups()).map(databaseGroupEntry), packWarning: null }
          : await loadPromptEntries();
      setEntries(loaded.entries);
      setPackWarning(loaded.packWarning);
      setPackWarningDismissed(false);
      setErrorMessage(null);
      setErrorIsLoad(false);
      hasLoaded.current = true;
      return loaded.entries;
    } catch (error) {
      setErrorMessage(tagGroupError(error));
      setErrorIsLoad(true);
      return null;
    } finally {
      setLoading(false);
    }
  }, [loadEntries, loadGroups]);

  const selectorVisible = embedded || selectorOpened;
  useEffect(() => {
    if ((selectorVisible || manageOpened) && initialGroups === undefined && initialEntries === undefined && !hasLoaded.current) void reloadGroups();
  }, [selectorVisible, manageOpened, initialGroups, initialEntries, reloadGroups]);
  const databaseGroups = entries.flatMap((entry) => {
    const group = entryDatabaseGroup(entry);
    return group === null ? [] : [group];
  });
  useEffect(() => {
    onGroupsChange?.(entries.flatMap((entry) => {
      const group = entryDatabaseGroup(entry);
      return group === null ? [] : [group];
    }));
  }, [entries, onGroupsChange]);
  useEffect(() => onEntriesChange?.(entries), [entries, onEntriesChange]);

  const styleGroups = entries.filter((entry) => entry.kind === "style");
  const negativeGroups = entries.filter((entry) => entry.kind === "negative");
  const selectedEntries = entries
    .filter((entry) => selectedIds.includes(entry.id))
    .sort((a, b) => compareCategories(a.category, b.category));
  const groupCount = selectedEntries.length;
  const selectedFor = (items: PromptEntry[]) => items.filter((entry) => selectedIds.includes(entry.id)).length;
  const categoryOptions = useMemo(
    () => [...STANDARD_CATEGORIES.flatMap((category) => [category.value, category.label]), ...entries.map((entry) => entry.category)],
    [entries],
  );
  // One set of names for every view, so each category in use reads differently from every other.
  const nameOf = useMemo(
    () => categoryNamer([...STANDARD_CATEGORIES.map((category) => category.value), ...entries.map((entry) => entry.category)], t),
    [entries, t],
  );
  const formCategory = formCategoryInput ?? nameOf(formCategoryStored);
  // The stored category, shown by its name in the active language, is saved as it is stored.
  const categoryResolution = formCategoryInput === null || formCategoryInput === nameOf(formCategoryStored)
    ? { value: formCategoryStored, matched: true, valid: true }
    : resolveShownCategory(formCategoryInput, categoryOptions, nameOf);

  const resetForm = () => {
    setEditingId(null);
    setFormName("");
    setFormGroup("");
    setFormDescription("");
    setFormKind("style");
    setFormCategoryStored("general");
    setFormCategoryInput(null);
    setFormTags("");
    setFormError(null);
  };

  const handleStartEdit = (group: TagGroup) => {
    setEditingId(group.id);
    setFormName(group.name);
    setFormGroup(group.group);
    setFormDescription(group.description);
    setFormKind(group.kind);
    setFormCategoryStored(group.category);
    setFormCategoryInput(null);
    setFormTags(group.tags.join(", "));
    setFormError(null);
  };

  const handleSaveGroup = async () => {
    const normalizedName = formName.normalize("NFC").trim();
    const normalizedGroup = formGroup.normalize("NFC").trim();
    const normalizedDescription = formDescription.normalize("NFC").trim();
    if (Array.from(normalizedName).length === 0 || Array.from(normalizedName).length > 64) {
      setFormError({ key: "tagGroups.error.nameLength" });
      return;
    }
    if (!categoryResolution.valid) {
      setFormError({ key: "tagGroups.error.categoryLength" });
      return;
    }
    if (Array.from(normalizedGroup).length > 128) {
      setFormError({ key: "tagGroups.error.groupLength" });
      return;
    }
    if (Array.from(normalizedDescription).length > 1024) {
      setFormError({ key: "tagGroups.error.descriptionLength" });
      return;
    }
    const parsedTags = formTags.split(/[,，\n]+/).map((tag) => tag.trim()).filter(Boolean);
    if (parsedTags.length === 0) {
      setFormError({ key: "tagGroups.error.noTags" });
      return;
    }
    setFormSubmitting(true);
    setFormError(null);
    try {
      if (editingId) {
        const updated = await updateTagGroup(editingId, {
          name: normalizedName,
          kind: formKind,
          category: categoryResolution.value,
          group: normalizedGroup,
          description: normalizedDescription,
          tags: parsedTags,
        });
        setEntries((current) => current.map((entry) => entry.id === editingId ? databaseGroupEntry(updated) : entry));
      } else {
        const payload: CreateTagGroupRequest = {
          name: normalizedName,
          kind: formKind,
          category: categoryResolution.value,
          group: normalizedGroup,
          description: normalizedDescription,
          tags: parsedTags,
        };
        const created = await createTagGroup(payload);
        setEntries((current) => [databaseGroupEntry(created), ...current]);
      }
      resetForm();
    } catch (error) {
      setFormError(tagGroupError(error));
    } finally {
      setFormSubmitting(false);
    }
  };

  const handleChangeCategory = async (group: TagGroup, category: string) => {
    setChangingCategoryIds((current) => new Set(current).add(group.id));
    setErrorMessage(null);
    setErrorIsLoad(false);
    try {
      const updated = await updateTagGroup(group.id, { category });
      setEntries((current) => current.map((item) => item.id === group.id ? databaseGroupEntry(updated) : item));
    } catch (error) {
      setErrorMessage(tagGroupError(error));
    } finally {
      setChangingCategoryIds((current) => {
        const next = new Set(current);
        next.delete(group.id);
        return next;
      });
    }
  };

  const openMove = (category: string) => {
    setMoveCategory(category);
    setMoveTotal(databaseGroups.filter((group) => categoryKey(group.category) === categoryKey(category)).length);
    setMoveSuccess(0);
    setMoveFailures([]);
    setMoveAttempted(false);
  };

  const handleMove = async (source: string, target: string, items: TagGroup[]) => {
    setMoving(true);
    setErrorMessage(null);
    setErrorIsLoad(false);
    const failures: TagGroup[] = [];
    let successes = 0;
    for (const item of items) {
      try {
        const updated = await updateTagGroup(item.id, { category: target });
        setEntries((current) => current.map((group) => group.id === item.id ? databaseGroupEntry(updated) : group));
        successes += 1;
      } catch (error) {
        failures.push(item);
        setErrorMessage(tagGroupError(error));
      }
    }
    const latest = await reloadGroups();
    setMoveSuccess((current) => current + successes);
    setMoveFailures(failures);
    setMoveAttempted(true);
    if (latest && !STANDARD_CATEGORIES.some((category) => categoryKey(category.value) === categoryKey(source) || categoryKey(category.label) === categoryKey(source)) && !latest.some((group) => categoryKey(group.category) === categoryKey(source))) {
      pickOne.dropCategory(source);
    }
    setMoving(false);
  };

  const handleConfirmDelete = async () => {
    if (!deletingGroup) return;
    setDeleteSubmitting(true);
    setDeleteError(null);
    try {
      await deleteTagGroup(deletingGroup.id);
      setEntries((current) => current.filter((group) => group.id !== deletingGroup.id));
      if (editingId === deletingGroup.id) resetForm();
      setDeletingGroup(null);
    } catch (error) {
      setDeleteError(tagGroupError(error));
    } finally {
      setDeleteSubmitting(false);
    }
  };

  const selectedEntryText = (entry: PromptEntry) =>
    t("tagGroups.selectedEntry", { group: entryGroupName(entry) || t("tagGroups.ungrouped"), name: entryName(entry) });

  const renderKindPanel = (kind: TagGroupKind, allGroups: PromptEntry[]) => {
    const presentCategories = new Set(allGroups.map((group) => categoryKey(group.category)));
    const selectedCategories = categoryFilters[kind].filter((key) => presentCategories.has(key));
    const matching = filterTagGroups(allGroups, filterText, selectedCategories);
    const filtersActive = filterText.trim().length > 0 || selectedCategories.length > 0;
    const sections = organizePromptEntries(matching);
    const categoryOpen = (panelKind: TagGroupKind, key: string) => filtersActive || (openCategories[`${panelKind}:${key}`] ?? true);
    const categorySelected = (section: PromptEntrySection) => [...section.ungrouped, ...section.groups.flatMap((group) => group.entries)]
      .filter((entry) => selectedIds.includes(entry.id)).length;
    const setAllCategories = (open: boolean) => setOpenCategories((current) => ({
      ...current,
      ...Object.fromEntries(sections.map((section) => [`${kind}:${section.key}`, open])),
    }));
    const emptyText = t(kind === "style" ? "tagGroups.empty.style" : "tagGroups.empty.negative", { manage: t("tagGroups.manage") });
    return (
      <Paper p="xs" withBorder radius="sm">
        <Stack gap="xs">
          <TagGroupFilters nameOf={nameOf}
            groups={allGroups}
            text={filterText}
            onTextChange={setFilterText}
            categoryKeys={selectedCategories}
            onCategoryKeysChange={(next) => setCategoryFilters((current) => ({ ...current, [kind]: next }))}
          />
          {loading ? <Loader size="xs" /> : allGroups.length === 0 ? (
            <Text size="xs" c="dimmed">{emptyText}</Text>
          ) : matching.length === 0 ? (
            <Text size="xs" c="dimmed">{t("tagGroups.noMatch")}</Text>
          ) : (
            <Stack gap="sm">
              {sections.length > 1 && !filtersActive && (
                <Group gap="xs" justify="flex-end">
                  <Button variant="subtle" size="compact-xs" color="gray" onClick={() => setAllCategories(false)} data-testid={`btn-collapse-categories-${kind}`}>{t("common.collapseAll")}</Button>
                  <Button variant="subtle" size="compact-xs" color="gray" onClick={() => setAllCategories(true)} data-testid={`btn-expand-categories-${kind}`}>{t("common.expandAll")}</Button>
                </Group>
              )}
              {sections.map((section) => (
                <Stack key={section.key} gap="xs" data-testid={`prompt-category-${encodeURIComponent(section.key)}`}>
                  <Button
                    variant="light"
                    size="compact-sm"
                    color={categoryColor(section.category)}
                    style={{ alignSelf: "flex-start", maxWidth: "100%" }}
                    aria-expanded={categoryOpen(kind, section.key)}
                    data-testid={`prompt-category-toggle-${encodeURIComponent(section.key)}`}
                    onClick={() => setOpenCategories((current) => ({ ...current, [`${kind}:${section.key}`]: !categoryOpen(kind, section.key) }))}
                  >
                    <span aria-hidden="true" style={{ marginInlineEnd: 6 }}>{categoryOpen(kind, section.key) ? "▼" : "▶"}</span>{categorySelected(section) > 0
                      ? t("tagGroups.categoryHeadingSelected", { category: categoryTitle(section.category, t, nameOf), count: section.count, selected: categorySelected(section) })
                      : t("tagGroups.categoryHeading", { category: categoryTitle(section.category, t, nameOf), count: section.count })}
                  </Button>
                  {categoryOpen(kind, section.key) && <Stack gap="xs" pl="xs" style={{ borderLeft: "2px solid var(--mantine-color-dark-4)" }}>
                  {section.ungrouped.length > 0 && <TagGroupButtons nameOf={nameOf}
                    groups={section.ungrouped}
                    selectedIds={selectedIds}
                    kind={kind}
                    onToggle={(entry) => onSelectedIdsChange(selectPromptEntry(selectedIds, entry, entries, pickOne.isPickOne))}
                  />}
                  {section.groups.map((group) => {
                    const stateKey = `${section.key}\u0000${group.key}`;
                    const selectedCount = group.entries.filter((entry) => selectedIds.includes(entry.id)).length;
                    const defaultOpen = selectedCount > 0;
                    const isOpen = filtersActive || (openEntryGroups[stateKey] ?? defaultOpen);
                    const first = group.entries[0]!;
                    const groupRule = first.source === "pack"
                      ? first.pick ?? (pickOne.isPickOne(first.category) ? "one" : "many")
                      : null;
                    const testKey = encodeURIComponent(stateKey);
                    return (
                      <Card key={stateKey} withBorder p="xs" radius="sm" data-testid={`prompt-entry-group-${testKey}`} data-group-name={group.name}>
                        <Stack gap="xs">
                          <Group justify="space-between" align="center" wrap="wrap">
                            <Button
                              variant="subtle"
                              size="compact-xs"
                              aria-expanded={isOpen}
                              title={entryGroupName(first) !== group.name ? group.name : undefined}
                              data-testid={`prompt-entry-group-toggle-${testKey}`}
                              onClick={() => setOpenEntryGroups((current) => ({ ...current, [stateKey]: !isOpen }))}
                            >
                              {selectedCount > 0
                                ? t("tagGroups.entryGroupSelected", { name: entryGroupName(first), count: group.entries.length, selected: selectedCount })
                                : t("tagGroups.entryGroup", { name: entryGroupName(first), count: group.entries.length })}
                            </Button>
                            {groupRule !== null && (
                              <Badge size="xs" variant="light" data-testid={`prompt-entry-group-rule-${testKey}`}>
                                {t(groupRule === "one" ? "tagGroups.rule.one" : "tagGroups.rule.many")}
                              </Badge>
                            )}
                          </Group>
                          {isOpen && (
                            <Collapse expanded transitionDuration={0}>
                              <TagGroupButtons nameOf={nameOf}
                                groups={group.entries}
                                selectedIds={selectedIds}
                                kind={kind}
                                onToggle={(entry) => onSelectedIdsChange(selectPromptEntry(selectedIds, entry, entries, pickOne.isPickOne))}
                              />
                            </Collapse>
                          )}
                        </Stack>
                      </Card>
                    );
                  })}
                  </Stack>}
                </Stack>
              ))}
            </Stack>
          )}
        </Stack>
      </Paper>
    );
  };

  return (
    <Stack gap="xs" data-testid="tag-group-selector">
      {!embedded ? (
        <Group justify="space-between" align="center" wrap="wrap">
          <Group gap="xs" wrap="wrap">
            <Button variant="subtle" size="compact-xs" onClick={() => setSelectorOpened((opened) => !opened)} aria-expanded={selectorOpened} data-testid="btn-toggle-tag-groups">
              <span aria-hidden="true">{selectorOpened ? "▼" : "▶"}</span> 🏷️ {t("tagGroups.title")}
            </Button>
            {(hasLoaded.current || entries.length > 0) && <>
              <Badge size="xs" variant="light" color="violet">{t("tagGroups.count.style", { count: styleGroups.length })}</Badge>
              <Badge size="xs" variant="light" color="red">{t("tagGroups.count.negative", { count: negativeGroups.length })}</Badge>
            </>}
            {groupCount > 0 && <>
              <Badge size="xs" variant="filled" color="grape" data-testid="tag-group-selected-count">{t("common.selectedCount", { count: groupCount })}</Badge>
              <Button variant="subtle" size="compact-xs" color="gray" onClick={() => onSelectedIdsChange([])} data-testid="btn-clear-tag-groups">{t("common.clearSelection")}</Button>
            </>}
          </Group>
          <Button variant="light" size="compact-xs" onClick={() => { resetForm(); setManageOpened(true); }} data-testid="btn-manage-tag-groups">⚙️ {t("tagGroups.manage")}</Button>
        </Group>
      ) : (
        <Group justify="flex-end">
          <Button variant="light" size="compact-xs" onClick={() => { resetForm(); setManageOpened(true); }} data-testid="btn-manage-tag-groups">⚙️ {t("tagGroups.manage")}</Button>
        </Group>
      )}

      {selectorVisible && errorMessage && <StatusBlock kind="error" size="sm" retrying={loading} onRetry={errorIsLoad ? () => { void reloadGroups(); } : undefined}>{formatNotice(t, errorMessage)}</StatusBlock>}
      {selectorVisible && packWarning !== null && !packWarningDismissed && (
        <Alert
          color="yellow"
          p="xs"
          withCloseButton
          onClose={() => setPackWarningDismissed(true)}
          data-testid="prompt-pack-warning"
        >
          {formatNotice(t, packWarning)}
        </Alert>
      )}
      {selectorVisible && (
        <TagGroupSearch
          nameOf={nameOf}
          entries={entries}
          selectedIds={selectedIds}
          onChoose={(entry) => onSelectedIdsChange(selectPromptEntry(selectedIds, entry, entries, pickOne.isPickOne))}
        />
      )}
      {selectorVisible && (
        <Tabs value={activeKind} onChange={(value) => value && setActiveKind(value as TagGroupKind)} variant="pills" keepMounted>
          <Tabs.List grow>
            <Tabs.Tab value="style" data-testid="tag-group-tab-style">
              {selectedFor(styleGroups) > 0
                ? t("tagGroups.tab.styleSelected", { count: styleGroups.length, selected: selectedFor(styleGroups) })
                : t("tagGroups.tab.style", { count: styleGroups.length })}
            </Tabs.Tab>
            <Tabs.Tab value="negative" data-testid="tag-group-tab-negative">
              {selectedFor(negativeGroups) > 0
                ? t("tagGroups.tab.negativeSelected", { count: negativeGroups.length, selected: selectedFor(negativeGroups) })
                : t("tagGroups.tab.negative", { count: negativeGroups.length })}
            </Tabs.Tab>
          </Tabs.List>
          {selectedEntries.length > 0 && (
            <Stack gap={4} mt="xs" data-testid="selected-prompt-entries">
              <Text size="xs" fw={600}>{t("common.selected")}</Text>
              <Group gap="xs" wrap="wrap">
                {selectedEntries.map((entry) => (
                  <Button
                    key={entry.id}
                    variant="light"
                    color="violet"
                    size="compact-xs"
                    aria-label={t("tagGroups.deselect", { entry: selectedEntryText(entry) })}
                    rightSection={<IconX size={12} aria-hidden="true" />}
                    data-testid={`selected-prompt-entry-${entry.id}`}
                    onClick={() => onSelectedIdsChange(deselectPromptEntry(selectedIds, entry.id))}
                  >
                    {selectedEntryText(entry)}
                  </Button>
                ))}
              </Group>
              {selectedEntries.filter((entry) => entry.description).map((entry) => (
                <Text key={entry.id} size="xs" c="dimmed" style={{ whiteSpace: "pre-line" }} data-testid={`selected-description-${entry.id}`}>
                  {t("tagGroups.description", { name: entryName(entry), description: entry.description })}
                </Text>
              ))}
            </Stack>
          )}
          <Tabs.Panel value="style" pt="xs">{renderKindPanel("style", styleGroups)}</Tabs.Panel>
          <Tabs.Panel value="negative" pt="xs">{renderKindPanel("negative", negativeGroups)}</Tabs.Panel>
        </Tabs>
      )}

      <Modal opened={manageOpened} onClose={() => { setManageOpened(false); resetForm(); }} title={`⚙️ ${t("tagGroups.manage")}`} size="lg" closeButtonProps={{ "aria-label": t("tagGroups.closeManage") }} classNames={{ root: "generate-panel__touch-targets" }} styles={{ body: { maxHeight: "70vh", overflowY: "auto" } }}>
        <Stack gap="md">
          {errorMessage && <Alert color="red" p="xs" data-testid="tag-group-management-error">{formatNotice(t, errorMessage)}</Alert>}
          {formError && <Alert color="red" p="xs">{formatNotice(t, formError)}</Alert>}
          <Button variant="light" size="xs" onClick={() => setCategoriesOpened(true)} data-testid="btn-manage-categories">{t("tagGroups.categories.title")}</Button>
          <Card withBorder p="sm" radius="md">
            <Stack gap="xs">
              <Text fw={600} size="sm">{editingId ? t("tagGroups.form.edit") : t("tagGroups.form.new")}</Text>
              <Group grow align="flex-start">
                <TextInput label={t("tagGroups.form.name")} placeholder={t("tagGroups.form.namePlaceholder")} value={formName} onChange={(event: ChangeEvent<HTMLInputElement>) => setFormName(event.currentTarget.value)} required data-testid="input-tag-group-name" />
                <Stack gap={4}>
                  <Text size="xs" fw={500}>{t("tagGroups.form.kind")}</Text>
                  <SegmentedControl value={formKind} onChange={(value) => setFormKind(value as TagGroupKind)} data={[{ label: t("tagGroups.kind.style"), value: "style" }, { label: t("tagGroups.kind.negative"), value: "negative" }]} data-testid="select-tag-group-kind" />
                </Stack>
              </Group>
              <Autocomplete
                label={t("tagGroups.form.category")}
                data={Array.from(new Set(categoryOptions.map((option) => nameOf(option))))}
                value={formCategory}
                onChange={setFormCategoryInput}
                error={formCategory && !categoryResolution.valid ? t("tagGroups.error.categoryLength") : undefined}
                data-testid="select-tag-group-category"
              />
              <Text size="xs" c="dimmed" data-testid="tag-group-category-saved-as">{t("tagGroups.form.savedAs", { value: categoryResolution.value })}</Text>
              <Autocomplete
                label={t("tagGroups.form.group")}
                data={Array.from(new Set(databaseGroups.map((group) => group.group).filter(Boolean)))}
                value={formGroup}
                onChange={setFormGroup}
                error={Array.from(formGroup.normalize("NFC").trim()).length > 128 ? t("tagGroups.error.groupLength") : undefined}
                data-testid="input-tag-group-group"
              />
              <Textarea
                label={t("tagGroups.form.description")}
                placeholder={t("tagGroups.form.descriptionPlaceholder")}
                value={formDescription}
                onChange={(event: ChangeEvent<HTMLTextAreaElement>) => setFormDescription(event.currentTarget.value)}
                error={Array.from(formDescription.normalize("NFC").trim()).length > 1024 ? t("tagGroups.error.descriptionLength") : undefined}
                minRows={2}
                data-testid="input-tag-group-description"
              />
              <Textarea label={t("tagGroups.form.tags")} placeholder={t("tagGroups.form.tagsPlaceholder", { tags: TAGS_EXAMPLE })} value={formTags} onChange={(event: ChangeEvent<HTMLTextAreaElement>) => setFormTags(event.currentTarget.value)} minRows={2} required data-testid="input-tag-group-tags" />
              <Group justify="flex-end" gap="xs">
                {editingId && <Button variant="default" size="xs" onClick={resetForm} data-testid="btn-cancel-edit-tag-group">{t("tagGroups.form.cancelEdit")}</Button>}
                <Button size="xs" onClick={handleSaveGroup} loading={formSubmitting} disabled={!categoryResolution.valid} data-testid="btn-save-tag-group">{editingId ? t("common.saveChanges") : t("tagGroups.form.create")}</Button>
              </Group>
            </Stack>
          </Card>

          <Stack gap="xs">
            <Text fw={600} size="sm">{t("tagGroups.existing", { count: databaseGroups.length })}</Text>
            {databaseGroups.length === 0 ? <Text size="xs" c="dimmed">{t("tagGroups.none")}</Text> : databaseGroups.map((group) => (
              <Card key={group.id} withBorder p="xs" radius="sm" data-testid={`tag-group-item-${group.id}`}>
                <Group justify="space-between" align="center" wrap="wrap">
                  <Stack gap={2} style={{ minWidth: 0, flex: 1 }}>
                    <Group gap="xs" wrap="wrap">
                      <Badge size="xs" color={group.kind === "style" ? "violet" : "red"}>{t(group.kind === "style" ? "tagGroups.kind.style" : "tagGroups.kind.negative")}</Badge>
                      <Badge size="xs" variant="outline">{nameOf(group.category)}</Badge>
                      <Text fw={600} size="sm">{group.name}</Text>
                      {group.group && <Badge size="xs" variant="outline">{group.group}</Badge>}
                    </Group>
                    {group.description && <Text size="xs" style={{ whiteSpace: "pre-line" }} data-testid={`tag-group-description-${group.id}`}>{group.description}</Text>}
                    <Text size="xs" c="dimmed" lineClamp={2}>{group.tags.join(", ")}</Text>
                  </Stack>
                  <Group gap={4} wrap="wrap">
                    <TagGroupCategoryMenu nameOf={nameOf} group={group} groups={databaseGroups} disabled={moving || changingCategoryIds.has(group.id)} onChoose={(category) => void handleChangeCategory(group, category)} />
                    <Button size="compact-xs" variant="subtle" onClick={() => handleStartEdit(group)} disabled={moving || changingCategoryIds.has(group.id)} data-testid={`btn-edit-tag-group-${group.id}`}>{t("common.edit")}</Button>
                    <Button size="compact-xs" variant="subtle" color="red" onClick={() => { setDeleteError(null); setDeletingGroup(group); }} disabled={moving || changingCategoryIds.has(group.id)} data-testid={`btn-delete-tag-group-${group.id}`}>{t("common.delete")}</Button>
                  </Group>
                </Group>
              </Card>
            ))}
          </Stack>
        </Stack>
      </Modal>

      <TagGroupCategoriesModal nameOf={nameOf}
        opened={categoriesOpened}
        groups={databaseGroups}
        onClose={() => setCategoriesOpened(false)}
        isPickOne={pickOne.isPickOne}
        onPickOneChange={pickOne.setPickOne}
        onMove={openMove}
      />
      <TagGroupMoveDialog nameOf={nameOf}
        opened={moveCategory !== null}
        source={moveCategory}
        groups={databaseGroups}
        isPickOne={pickOne.isPickOne}
        busy={moving}
        attempted={moveAttempted}
        moved={moveSuccess}
        total={moveTotal}
        failures={moveFailures}
        onClose={() => setMoveCategory(null)}
        onMove={(source, target, items) => void handleMove(source, target, items)}
      />

      <Modal opened={deletingGroup !== null} onClose={() => { if (!deleteSubmitting) { setDeletingGroup(null); setDeleteError(null); } }} closeOnClickOutside={!deleteSubmitting} closeOnEscape={!deleteSubmitting} title={t("tagGroups.delete.title")} size="sm" classNames={{ root: "generate-panel__touch-targets" }}>
        <Stack gap="sm">
          {deleteError && <Alert color="red" p="xs" data-testid="delete-tag-group-error">{formatNotice(t, deleteError)}</Alert>}
          <Text size="sm">{t("tagGroups.delete.body", { name: deletingGroup?.name ?? "" })}</Text>
          <Group justify="flex-end" gap="xs">
            <Button variant="default" size="xs" onClick={() => { setDeletingGroup(null); setDeleteError(null); }} disabled={deleteSubmitting} data-testid="btn-cancel-delete-tag-group">{t("common.cancel")}</Button>
            <Button color="red" size="xs" onClick={handleConfirmDelete} loading={deleteSubmitting} data-testid="btn-confirm-delete-tag-group">{t("common.delete")}</Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}
