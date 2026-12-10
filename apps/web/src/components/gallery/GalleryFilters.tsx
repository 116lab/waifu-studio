import { useEffect, useId, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type Ref } from "react";
import {
  ActionIcon, Button, CloseButton, Drawer, Group, NativeSelect, Pill, Popover, SegmentedControl, Stack, Text, TextInput,
} from "@mantine/core";
import { IconAdjustmentsHorizontal, IconSearch } from "@tabler/icons-react";
import { getPresets, type Preset } from "../../api/client";
import { formatNotice, useI18n, type Notice, type Translate } from "../../i18n/index";
import { requestError } from "../requestError";
import {
  FILTER_KINDS, FILTER_RATINGS, type FilterCondition, type FilterKind, type FilterRating, type FilterValues, type GalleryFilterState,
  type TypedField,
} from "./useGalleryFilters";

/**
 * The props of a typed field: its value, a change that waits for the pause after typing, Enter that
 * searches at once, and the input method's composition, which holds the search until it ends. An
 * Enter that picks a candidate during composition (or reports key code 229 for it) searches nothing.
 */
function typedField(filters: GalleryFilterState, field: TypedField) {
  return {
    value: filters.values[field],
    onChange: (event: { currentTarget: HTMLInputElement }) => filters.change(field, event.currentTarget.value),
    onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      event.preventDefault();
      filters.apply(field);
    },
    onCompositionStart: () => filters.startComposition(),
    onCompositionEnd: (event: { currentTarget: HTMLInputElement }) => filters.endComposition(field, event.currentTarget.value),
  };
}

export function GallerySearchBox({ filters, inputRef }: { filters: GalleryFilterState; inputRef?: Ref<HTMLInputElement> }) {
  const { t } = useI18n();
  return <TextInput ref={inputRef} className="gallery-toolbar-search" size="sm" role="searchbox" aria-label={t("gallery.search.label")}
    placeholder={t("gallery.search.placeholder")} enterKeyHint="search" {...typedField(filters, "q")}
    leftSection={<IconSearch size={16} aria-hidden="true" />}
    rightSection={filters.values.q !== "" ? <CloseButton size="sm" aria-label={t("gallery.search.clear")} onClick={() => filters.remove("q")} /> : null} />;
}

function FilterFields({ filters, title }: { filters: GalleryFilterState; title?: ReactNode }) {
  const { t } = useI18n();
  const [presets, setPresets] = useState<Preset[] | null>(null);
  const [presetError, setPresetError] = useState<Notice | null>(null);
  const errorId = useId();
  const presetListId = useId();
  useEffect(() => {
    let active = true;
    void getPresets().then(value => { if (active) setPresets(value); })
      .catch(error => { if (active) setPresetError(requestError(error)); });
    return () => { active = false; };
  }, []);
  const { values } = filters;
  const presetNames = (presets ?? []).map(preset => preset.name);
  // A chosen preset stays listed while the presets load or after it was removed.
  const chosen = filters.applied.preset;
  if (chosen !== "" && !presetNames.includes(chosen)) presetNames.unshift(chosen);
  const dateProblem = filters.error !== null;
  return <Stack gap="sm">
    {title}
    <TextInput label={t("gallery.filters.prompt")} {...typedField(filters, "prompt")} />
    <TextInput label={t("gallery.filters.negativePrompt")} {...typedField(filters, "negative_prompt")} />
    {/* A typed name is searched as it is, so a preset that is gone can still be found; the list
        offers the installed presets and the one chosen. */}
    <TextInput label={t("gallery.filters.preset")} placeholder={t("gallery.filters.presetAny")} list={presetListId} autoComplete="off"
      {...typedField(filters, "preset")} onBlur={() => filters.apply("preset")}
      onChange={event => {
        filters.change("preset", event.currentTarget.value);
        // A name picked from the list arrives as one replacement rather than as typing, and applies at once.
        const inputType = (event.nativeEvent as Partial<InputEvent>).inputType;
        if ((inputType === undefined || inputType === "insertReplacementText") && presetNames.includes(event.currentTarget.value)) filters.apply("preset");
      }} />
    <datalist id={presetListId}>{presetNames.map(name => <option key={name} value={name} />)}</datalist>
    {presetError && <Text size="xs" c="red" role="alert">{formatNotice(t, { key: "gallery.filters.presetsUnavailable", params: { error: presetError } })}</Text>}
    <Group gap="sm" grow wrap="nowrap" align="flex-start">
      {/* No numeric keypad: a phone's has no “-” for YYYY-MM-DD. */}
      <TextInput label={t("gallery.filters.dateFrom")} placeholder={t("gallery.filters.datePlaceholder")} {...typedField(filters, "from")}
        error={dateProblem} aria-describedby={dateProblem ? errorId : undefined} />
      <TextInput label={t("gallery.filters.dateTo")} placeholder={t("gallery.filters.datePlaceholder")} {...typedField(filters, "to")}
        error={dateProblem} aria-describedby={dateProblem ? errorId : undefined} />
    </Group>
    {filters.error && <Text id={errorId} size="xs" c="red" role="alert">{formatNotice(t, filters.error)}</Text>}
    <Stack gap={4}>
      <Text size="sm" fw={500} id={`${errorId}-kind`}>{t("gallery.filters.kind")}</Text>
      {/* One ordered radio group keeps its native arrow-key order in the responsive layout. */}
      <div className="gallery-filters-kind-container">
        <SegmentedControl size="sm" fullWidth withItemsBorders={false} className="gallery-filters-kind" aria-labelledby={`${errorId}-kind`} value={values.kind}
          data={[{ value: "", label: t("gallery.filters.kind.all") }, ...FILTER_KINDS.map(kind => ({ value: kind, label: t(`gallery.filters.kind.${kind}`) }))]}
          onChange={value => filters.change("kind", value as FilterKind)} />
      </div>
      <Text size="xs" c="dimmed">{t("gallery.filters.kindHint")}</Text>
    </Stack>
    <NativeSelect label={t("gallery.filters.rating")} value={values.rating}
      data={[{ value: "", label: t("gallery.filters.rating.all") }, ...FILTER_RATINGS.map(rating => ({ value: rating, label: t(`gallery.filters.rating.${rating}`) }))]}
      onChange={event => filters.change("rating", event.currentTarget.value as FilterRating)} />
    <Group justify="flex-end">
      <Button size="sm" variant="subtle" disabled={!filters.any} onClick={filters.clearAll}>{t("gallery.filters.clearAll")}</Button>
    </Group>
  </Stack>;
}

/**
 * The Filters button and its panel: a popover beside the button from 48em, a bottom sheet below it,
 * where a popover would have no room beside the toolbar.
 */
export function GalleryFiltersControl({ filters, isPhone }: { filters: GalleryFilterState; isPhone: boolean }) {
  const { t } = useI18n();
  const [opened, setOpenedState] = useState(false);
  const titleId = useId();
  // However the panel closes, a preset typed in it applies: a click outside unmounts the field before
  // its blur would.
  function setOpened(next: boolean) {
    if (!next) filters.apply("preset");
    setOpenedState(next);
  }
  const count = filters.active.length;
  const name = count > 0 ? t("gallery.filters.buttonActive", { count }) : t("gallery.filters.button");
  // The count is drawn from its data attribute, outside the button's text, so the name, which says
  // the count in words, starts with the visible label in every language.
  const badge = count > 0 ? <span className="gallery-filters-count" data-count={count} aria-hidden="true" /> : null;
  if (isPhone) {
    return <>
      <ActionIcon className="gallery-toolbar-filters" size={36} variant={count > 0 ? "light" : "default"} aria-label={name}
        aria-haspopup="dialog" aria-expanded={opened} onClick={() => setOpened(true)}>
        <IconAdjustmentsHorizontal size={18} aria-hidden="true" />{badge}
      </ActionIcon>
      <Drawer opened={opened} onClose={() => setOpened(false)} position="bottom" title={t("gallery.filters.title")}
        closeButtonProps={{ "aria-label": t("common.close") }} transitionProps={{ duration: 0 }} className="gallery-filters-sheet">
        <FilterFields filters={filters} />
      </Drawer>
    </>;
  }
  return <Popover opened={opened} onChange={setOpened} position="bottom-end" width={340} shadow="md" trapFocus returnFocus
    withinPortal transitionProps={{ duration: 0 }}>
    <Popover.Target>
      <Button className="gallery-toolbar-filters" size="sm" variant={count > 0 ? "light" : "default"} aria-label={name}
        aria-haspopup="dialog" aria-expanded={opened} leftSection={<IconAdjustmentsHorizontal size={16} aria-hidden="true" />}
        rightSection={badge} onClick={() => setOpened(!opened)}>{t("gallery.filters.button")}</Button>
    </Popover.Target>
    <Popover.Dropdown role="dialog" aria-labelledby={titleId} className="gallery-filters-panel">
      {/* Opening focuses the title, so focus starts at the top of the panel rather than in a field. */}
      <FilterFields filters={filters} title={<Text fw={600} id={titleId} tabIndex={-1} data-autofocus>{t("gallery.filters.title")}</Text>} />
    </Popover.Dropdown>
  </Popover>;
}

function conditionLabel(condition: FilterCondition, values: FilterValues, t: Translate): string {
  switch (condition) {
    case "prompt": return t("gallery.filters.chip.prompt", { value: values.prompt });
    case "negative_prompt": return t("gallery.filters.chip.negativePrompt", { value: values.negative_prompt });
    case "preset": return t("gallery.filters.chip.preset", { value: values.preset });
    case "date": return values.from && values.to ? t("gallery.filters.chip.dateRange", { from: values.from, to: values.to })
      : values.from ? t("gallery.filters.chip.dateFrom", { from: values.from }) : t("gallery.filters.chip.dateTo", { to: values.to });
    case "kind": return t("gallery.filters.chip.kind", { kind: t(`gallery.filters.kind.${values.kind as Exclude<FilterKind, "">}`) });
    case "rating": return t("gallery.filters.chip.rating", { rating: t(`gallery.filters.rating.${values.rating as Exclude<FilterRating, "">}`) });
  }
}

/** The applied conditions of the Filters panel as removable chips, with Clear all for every condition. */
export function GalleryFilterChips({ filters }: { filters: GalleryFilterState }) {
  const { t } = useI18n();
  // A keyword alone shows in the search box, which has its own clear button.
  if (filters.active.length === 0) return null;
  const chips: ReactNode[] = filters.active.map(condition => {
    const label = conditionLabel(condition, filters.applied, t);
    return <Pill key={condition} size="md" withRemoveButton className="gallery-filter-chip" title={label}
      removeButtonProps={{ "aria-label": t("gallery.filters.remove", { filter: label }), tabIndex: 0, "aria-hidden": false }} onRemove={() => filters.remove(condition)}>{label}</Pill>;
  });
  return <Group className="gallery-filter-chips" gap="xs" role="group" aria-label={t("gallery.filters.active")}>
    {chips}
    <Button size="xs" variant="subtle" onClick={filters.clearAll}>{t("gallery.filters.clearAll")}</Button>
  </Group>;
}
