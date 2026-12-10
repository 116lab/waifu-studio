import { Drawer, Loader, SegmentedControl, Stack, Text } from "@mantine/core";
import type { CharacterCard } from "../../api/client";
import { useI18n } from "../../i18n";
import { LazySurface } from "../ui/LazySurface";
import { LazyTagGroupSelector } from "../lazySurfaces";
import { CHARACTER_SLOT_LABELS } from "../character/slots";
import type { LoadedPromptEntries, PromptEntry } from "../tags/promptPackEntries";
import type { Notice } from "../../i18n";
import type { useLazyDrawer } from "../ui/useLazyDrawer";

type TagsDrawerProps = {
  drawer: ReturnType<typeof useLazyDrawer>;
  selectedCharacters: CharacterCard[];
  /** The character the groups go to, or undefined for the shared prompt. */
  tagCard: CharacterCard | undefined;
  tagTarget: string;
  setTagTarget: (target: string) => void;
  tagTargetCounts: ReadonlyMap<string, number>;
  groupViewIds: string[];
  setGroupViewIds: (ids: string[]) => void;
  tagGroups: PromptEntry[];
  setTagGroups: (entries: PromptEntry[]) => void;
  tagGroupsLoaded: boolean;
  loadCurrentTagGroups: () => Promise<LoadedPromptEntries>;
  tagPackWarning: Notice | null;
};

/** The drawer the Create form's Tag groups opens: where the groups go, and the lazily loaded selector. */
export function TagsDrawer({
  drawer, selectedCharacters, tagCard, tagTarget, setTagTarget, tagTargetCounts, groupViewIds, setGroupViewIds,
  tagGroups, setTagGroups, tagGroupsLoaded, loadCurrentTagGroups, tagPackWarning,
}: TagsDrawerProps) {
  const { t } = useI18n();
  /** The name a slot shows; an unsaved character without a name reads “Unsaved character” in the active language. */
  const slotName = (card: CharacterCard) => card.name.trim() === "" ? t("character.unsaved") : card.name;
  return (
    <Drawer
      opened={drawer.opened}
      onClose={drawer.close}
      title={t("tagGroups.title")}
      position="right"
      size="xl"
      closeButtonProps={{ "aria-label": t("common.close") }}
      transitionProps={{ duration: 0 }}
      classNames={{ root: "ws-touch-targets" }}
      data-testid="tags-drawer"
    >
      {selectedCharacters.length === 0 && (
        <Text size="xs" c="dimmed" mb="sm" data-testid="tag-target-none">
          {t("generate.tags.noTarget")}
        </Text>
      )}
      {selectedCharacters.length > 0 && (
        <Stack gap={4} mb="sm">
          <Text size="sm" fw={500}>{t("generate.tags.applyTo")}</Text>
          <SegmentedControl
            size="xs"
            fullWidth
            aria-label={t("generate.tags.applyTo")}
            data-testid="tag-target"
            value={tagCard === undefined ? "shared" : tagTarget}
            onChange={setTagTarget}
            styles={{ control: { minWidth: 0 }, label: { minWidth: 0, overflow: "hidden", paddingInline: 6 }, innerLabel: { minWidth: 0, width: "100%" } }}
            data={[
              { value: "shared", name: t("generate.tags.shared") },
              ...selectedCharacters.map((card, index) => ({
                value: CHARACTER_SLOT_LABELS[index]!,
                name: t("generate.tags.slot", { slot: CHARACTER_SLOT_LABELS[index]!, name: slotName(card) }),
              })),
            ].map(({ value, name }) => ({
              value,
              label: (
                <span style={{ display: "flex", width: "100%", minWidth: 0, justifyContent: "center" }}>
                  <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</span>
                  {(tagTargetCounts.get(value) ?? 0) > 0 && (
                    <span style={{ flex: "none", whiteSpace: "pre" }}>{` · ${tagTargetCounts.get(value)}`}</span>
                  )}
                </span>
              ),
            }))}
          />
          <Text size="xs" c="dimmed" data-testid="tag-target-hint">
            {t("generate.tags.targetHint")}
          </Text>
        </Stack>
      )}
      {drawer.loaded && <LazySurface opener={drawer.opener.current} onFailure={drawer.fail} pending={
        <div role="status" aria-label={t("tagGroups.loadingSelector")}
          style={{ display: "grid", minHeight: 180, placeItems: "center" }}>
          <Loader size="sm" aria-hidden="true" />
        </div>
      }><LazyTagGroupSelector
          selectedIds={groupViewIds}
          onSelectedIdsChange={setGroupViewIds}
          onEntriesChange={setTagGroups}
          initialEntries={tagGroupsLoaded ? tagGroups : undefined}
          loadEntries={loadCurrentTagGroups}
          initialPackWarning={tagPackWarning}
          embedded
        /></LazySurface>}
    </Drawer>
  );
}
