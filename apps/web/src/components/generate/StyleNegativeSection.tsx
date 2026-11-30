import { Button, Collapse, Group, Stack, TagsInput, Text } from "@mantine/core";
import { IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import type { Preset } from "../../api/client";
import { useI18n } from "../../i18n";
import { CHARACTERS_MARKER, splitAtMarker } from "../character/promptMarker";
import { preloadTagGroupSelector } from "../lazySurfaces";
import { NegativePromptField } from "./NegativePromptField";

type StyleTagsSectionProps = {
  selectedPreset: Preset | undefined;
  /** How many Style tag groups are chosen, for the shared prompt and the characters together. */
  selectedGroupCount: number;
  tagsOpened: boolean;
  openTagGroups: (opener: HTMLElement) => void;
  clearTagGroups: () => void;
  styleTagsOpen: boolean;
  setStyleTagsOpen: (open: boolean | ((open: boolean) => boolean)) => void;
  styleTags: string[];
  setStyleTags: (tags: string[]) => void;
};

/** The tag tools, with Tag groups and its count, and the Style tags row that stands under them. */
export function StyleTagsSection({
  selectedPreset, selectedGroupCount, tagsOpened, openTagGroups, clearTagGroups, styleTagsOpen, setStyleTagsOpen, styleTags,
  setStyleTags,
}: StyleTagsSectionProps) {
  const { t } = useI18n();
  return (
    <>
      <Group gap="xs" wrap="wrap" role="group" aria-label={t("generate.tagTools")} className="generate-panel__tag-helpers" data-testid="tag-toolbar">
        <Group gap={4} wrap="nowrap" role="group" aria-label={t("tagGroups.title")} className="generate-panel__tag-segment">
          <Button
            type="button"
            variant="subtle"
            leftSection={<span aria-hidden="true"><IconChevronRight size={14} /></span>}
            onMouseEnter={preloadTagGroupSelector}
            onFocus={preloadTagGroupSelector}
            onClick={(event) => openTagGroups(event.currentTarget)}
            aria-expanded={tagsOpened}
            data-testid="btn-toggle-tag-groups"
          >
            {t("tagGroups.title")}
          </Button>
          <Text size="xs" c="dimmed" className="generate-panel__tag-count" data-testid="tag-group-selected-count">
            {t("common.selectedCount", { count: selectedGroupCount })}
          </Text>
          {selectedGroupCount > 0 && (
            <Button
              type="button"
              variant="subtle"
              size="compact-xs"
              color="gray"
              onClick={clearTagGroups}
              data-testid="btn-clear-tag-groups"
            >
              {t("common.clearSelection")}
            </Button>
          )}
        </Group>
      </Group>

      {/* Style tags are positive prompt material, so they stand with Prompt and Tag groups, above Output and Negative. */}
      <Stack gap={12} className="generate-panel__style-tags">
        <Button
          type="button"
          variant="subtle"
          className="generate-panel__toggle"
          leftSection={<span aria-hidden="true">{styleTagsOpen ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}</span>}
          justify="space-between"
          aria-expanded={styleTagsOpen}
          onClick={() => setStyleTagsOpen((opened) => !opened)}
          data-testid="toggle-style-tags"
        >
          <span>{t("generate.styleTags")}</span>
          <Text size="xs" c="dimmed" lineClamp={1} data-testid="style-tags-summary">
            {styleTags.join(", ") || t("generate.empty")}
          </Text>
        </Button>
        <Collapse expanded={styleTagsOpen} keepMounted keepMountedMode="display-none">
          <TagsInput
            id="style-tags"
            label={t("generate.styleTags")}
            value={styleTags}
            onChange={setStyleTags}
            data={selectedPreset?.style_tags ?? []}
          />
        </Collapse>
      </Stack>
    </>
  );
}

type NegativeSectionProps = {
  selectedPreset: Preset | undefined;
  negativeOpen: boolean;
  setNegativeOpen: (open: boolean | ((open: boolean) => boolean)) => void;
  negativePrompt: string;
  setNegativePrompt: (prompt: string) => void;
  negativeTags: string[];
  setNegativeTags: (tags: string[]) => void;
};

/** The Negative row: the negative prompt and its tags, folded away until opened. */
export function NegativeSection({
  selectedPreset, negativeOpen, setNegativeOpen, negativePrompt, setNegativePrompt, negativeTags, setNegativeTags,
}: NegativeSectionProps) {
  const { t } = useI18n();
  return (
    <Stack gap={12} className="generate-panel__negative">
      <Button
        type="button"
        variant="subtle"
        className="generate-panel__toggle"
        leftSection={<span aria-hidden="true">{negativeOpen ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}</span>}
        justify="space-between"
        aria-expanded={negativeOpen}
        onClick={() => setNegativeOpen((opened) => !opened)}
        data-testid="toggle-negative-block"
      >
        <span>{t("tagGroups.kind.negative")}</span>
        <Text size="xs" c="dimmed" lineClamp={1}>
          {[negativePrompt.trim(), ...negativeTags].filter(Boolean).join(", ") || t("generate.empty")}
        </Text>
      </Button>
      <Collapse expanded={negativeOpen} keepMounted keepMountedMode="display-none">
        <Stack gap={12}>
          <NegativePromptField value={negativePrompt} onChange={setNegativePrompt} />
          {splitAtMarker(negativePrompt).markerIndex !== null && (
            <Text size="xs" c="dimmed" data-testid="negative-marker-note">
              {t("generate.negativeMarkerNote", { marker: CHARACTERS_MARKER })}
            </Text>
          )}
          <TagsInput
            id="negative-tags"
            label={t("generate.negativeTags")}
            value={negativeTags}
            onChange={setNegativeTags}
            data={selectedPreset?.negative_tags ?? []}
          />
        </Stack>
      </Collapse>
    </Stack>
  );
}
