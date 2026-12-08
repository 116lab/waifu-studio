import { Fragment, type ReactNode } from "react";
import { Anchor, Button, Group, Image, Stack, Text } from "@mantine/core";
import { sourceUrl, type Job } from "../api/client";
import { useI18n } from "../i18n";
import { characterHasName, hasSourceImage, recordedSize, regionParts } from "./jobRecipe";
import { loraEntries } from "./loraText";
import type { FilterValues } from "./useGalleryFilters";
import { copyRowButton, copyRowText, detailLines, parameterValue, ratingLabel } from "./viewerDetails";

/**
 * What a job record holds of the settings it was made with: preset, model, seed, steps, size, the prompts, the
 * tag groups, the characters, the content level, the detail steps, the LoRAs and the source image. The viewer's
 * details and the queue popover's expanded rows show it, so a job reads the same in both. `search` makes a recorded
 * value a button that searches the gallery for it, and `copy` adds Copy buttons beside the seed and the prompts;
 * without them the values are plain text.
 */
export function JobParameters({ job, search, copy, copied }: {
  job: Job;
  search?: (values: Partial<FilterValues>) => void;
  /** Copies a value; `id` names its button, which `copied` then shows as done for a moment. */
  copy?: (text: string, id: string) => void;
  copied?: string | null;
}) {
  const { t } = useI18n();
  const sourceStored = hasSourceImage(job);
  const loras = loraEntries(job.inputs["loras"]);
  const size = recordedSize(job);

  /** A recorded value as a link-styled button that searches the gallery for it, or as text where nothing can search. */
  function searchButton(text: string, label: string, values: Partial<FilterValues>): ReactNode {
    return search === undefined ? text
      // A button centres its text, so a value that wraps is set to the left like the text around it.
      : <Anchor component="button" type="button" fz="inherit" ta="left" className="gallery-viewer__search" aria-label={label} onClick={() => search(values)}>{text}</Anchor>;
  }

  function copyButton(text: string, id: string): ReactNode {
    return copy === undefined ? null
      : <Button size="compact-xs" variant="subtle" style={copyRowButton} onClick={() => copy(text, id)}>{copied === id ? t("common.copied") : t("common.copy")}</Button>;
  }

  /**
   * Each tag group on a line of its own, its name and kind followed by its tags, or its name and kind
   * alone when it holds none, so a negative group never reads as a style one; each tag searches the
   * gallery by keyword, since the prompt filters match only the typed prompt. Long ones wrap.
   */
  function tagGroupLines(groups: { id: string; name: string; kind: "style" | "negative"; tags: string[] }[]) {
    return groups.map(group => <Text key={group.id} pl="md" style={{ overflowWrap: "anywhere" }}>
      {group.tags.length === 0 ? t("viewer.tagGroupEmpty", { name: group.name, kind: t(`tagGroups.kind.${group.kind}`) }) : <>
        {t("viewer.tagGroupName", { name: group.name, kind: t(`tagGroups.kind.${group.kind}`) })}
        {group.tags.map((tag, position) => <Fragment key={position}>
          {position > 0 && ", "}
          {searchButton(tag, t("viewer.searchKeyword", { tag }), { q: tag })}
        </Fragment>)}
      </>}
    </Text>);
  }

  return (
      <Stack gap={4} aria-label={t("viewer.parameters")}>
        <Text style={{ overflowWrap: "anywhere" }}><Text span fw={600}>{t("viewer.label.preset")}</Text> {job.preset !== null && search !== undefined
          ? searchButton(job.preset, t("viewer.searchPreset", { preset: job.preset }), { preset: job.preset })
          : job.preset ?? t("common.none")}</Text>
        <Text><Text span fw={600}>{t("viewer.label.model")}</Text> {parameterValue(job, "model", t)}</Text>
        <Group gap="xs" align="flex-start" wrap="nowrap"><Text style={copyRowText}><Text span fw={600}>{t("viewer.label.seed")}</Text> {parameterValue(job, "seed", t)}</Text>{copyButton(parameterValue(job, "seed", t), "seed")}</Group>
        <Text><Text span fw={600}>{t("viewer.label.steps")}</Text> {parameterValue(job, "steps", t)}</Text>
        <Text><Text span fw={600}>{t("viewer.label.cfg")}</Text> {parameterValue(job, "cfg", t)}</Text>
        {size !== null && <Text><Text span fw={600}>{t("viewer.label.size")}</Text> {t("viewer.size", size)}</Text>}
        <Group gap="xs" align="flex-start" wrap="nowrap"><Text style={{ ...copyRowText, overflowWrap: "anywhere" }}><Text span fw={600}>{t("viewer.label.prompt")}</Text> {parameterValue(job, "prompt", t)}</Text>{copyButton(parameterValue(job, "prompt", t), "prompt")}</Group>
        {regionParts(job)?.map((part, index) => (
          <Group key={index} gap="xs" align="flex-start" wrap="nowrap"><Text style={{ ...copyRowText, overflowWrap: "anywhere" }}><Text span fw={600}>{index === 0 ? t("viewer.label.leftPrompt") : t("viewer.label.rightPrompt")}</Text> {part || t("viewer.emptyPrompt")}</Text>{copyButton(part, `prompt-${index}`)}</Group>
        ))}
        <Group gap="xs" align="flex-start" wrap="nowrap"><Text style={{ ...copyRowText, overflowWrap: "anywhere" }}><Text span fw={600}>{t("viewer.label.negativePrompt")}</Text> {parameterValue(job, "negative_prompt", t)}</Text>{copyButton(parameterValue(job, "negative_prompt", t), "negative")}</Group>
        {job.settings !== null && job.settings !== undefined && <>
          <Text><Text span fw={600}>{job.settings.version === 2 && job.settings.characters.some((character) => (character.tag_groups ?? []).length > 0) ? t("viewer.label.tagGroupsShared") : t("viewer.label.tagGroups")}</Text>{job.settings.tag_groups.length === 0 && ` ${t("common.none")}`}</Text>
          {tagGroupLines(job.settings.tag_groups)}
          {job.settings.version === 2 && job.settings.characters.map((character) => {
            const extra = character.extra?.trim() ?? "";
            const groups = character.tag_groups ?? [];
            return <Fragment key={character.id}>
              {/* The name searches by keyword for itself, which the keyword matches among characters' names. */}
              <Text style={{ overflowWrap: "anywhere" }}><Text span fw={600}>{t("viewer.label.character")}</Text> {!characterHasName(character) ? character.name
                : searchButton(character.name, t("viewer.searchCharacter", { name: character.name }), { q: character.name })}</Text>
              <Text style={{ overflowWrap: "anywhere" }}><Text span fw={600}>{t("viewer.label.characterWeight", { name: character.name })}</Text> {String(character.weight ?? 1)}</Text>
              {extra !== "" && <Text style={{ overflowWrap: "anywhere" }}><Text span fw={600}>{t("viewer.label.characterExtra", { name: character.name })}</Text> {extra}</Text>}
              {groups.length > 0 && <>
                <Text style={{ overflowWrap: "anywhere" }}><Text span fw={600}>{t("viewer.label.characterTagGroups", { name: character.name })}</Text></Text>
                {tagGroupLines(groups)}
              </>}
            </Fragment>;
          })}
          <Text><Text span fw={600}>{t("viewer.label.contentLevel")}</Text> {ratingLabel(job.settings.rating, t)}</Text>
        </>}
        {detailLines(job, t)}
        {loras !== null && <Text style={{ overflowWrap: "anywhere" }}><Text span fw={600}>{t("viewer.label.loras")}</Text> {loras.map(lora => t("viewer.lora", lora)).join(t("viewer.loraSeparator"))}</Text>}
        {sourceStored && <>{job.inputs["denoise"] !== undefined && <Text><Text span fw={600}>{t("viewer.label.denoise")}</Text> {parameterValue(job, "denoise", t)}</Text>}<Group gap="xs"><Image src={sourceUrl(job.id)} alt={t("viewer.sourceImage")} w={56} h={56} fit="cover" /><Text size="sm">{t("viewer.sourceImage")}</Text></Group></>}
      </Stack>
  );
}
