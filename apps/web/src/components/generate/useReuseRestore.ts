import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { CharacterCard, Job, Preset } from "../../api/client";
import type { Notice } from "../../i18n";
import { CHARACTER_SLOT_COUNT, normalizeCharacterWeight } from "../character/slots";
import { restoredDetailSteps, defaultDetailValue, type DetailValue } from "../detail/DetailFields";
import { inputText } from "../jobs/inputText";
import { isRetouchJob, maskRecord, type useRetouchState } from "../retouch/useRetouchState";
import { restoredMaskDetailValue } from "../retouch/request";
import { hasMessage } from "../../i18n";
import { restorePromptEntryIds, type LoadedPromptEntries } from "../tags/promptPackEntries";
import { draftFromSnapshot, recordedName, recordedSlotNote, reusedImageSize, type ImageSizeValue } from "./reuseHelpers";
import { reusableSource } from "./sourceHelpers";
import { addToExtra, addToPlainList, fallbackNotice, PACK_ENTRY_ID_PREFIX } from "./tagFallback";
import { tagsOrNone, type PendingRegenerate } from "./submitHelpers";
import type { SourceImageValue } from "./SourceImageField";
import type { SeedMode } from "./SeedField";
import type { readContentLevel } from "./contentLevel";
import type { useCharacterCast } from "./useCharacterCast";

type SetState<T> = Dispatch<SetStateAction<T>>;
type LatestSetter<T> = (next: T | ((current: T) => T)) => void;
type RetouchState = ReturnType<typeof useRetouchState>;
type Cast = ReturnType<typeof useCharacterCast>;

/** What the notice about a reused job's groups or cards says changed. */
export type ReuseNotice = { heading: Notice; lines: Notice[]; note?: Notice };

/**
 * What a restore reads and sets. The form keeps the state, as it does for a fresh form; the hook only puts a recorded
 * job's settings back into it, so each setter and ref here is the form's own.
 */
export type ReuseRestoreDeps = {
  presets: Preset[];
  reusedSettings: MutableRefObject<Job | null>;
  reuseApplyVersion: MutableRefObject<number>;
  regeneratingRef: MutableRefObject<PendingRegenerate | null>;
  setRegenerateStop: SetState<Notice[] | null>;
  setRegenerateReading: SetState<PendingRegenerate | null>;
  setReuseGroupsPending: (pending: boolean) => void;
  setReuseCastPending: (pending: boolean) => void;
  setReuseGroupNotice: SetState<ReuseNotice | null>;
  setReuseCastNotice: SetState<ReuseNotice | null>;
  setPresetName: SetState<string | null>;
  setImageSize: SetState<ImageSizeValue>;
  setDenoise: SetState<number | null>;
  setSource: SetState<SourceImageValue | null>;
  setDetailOn: SetState<boolean>;
  setDetailSteps: SetState<DetailValue[] | null>;
  setRatingLevel: SetState<ReturnType<typeof readContentLevel>>;
  setRatingReused: SetState<boolean>;
  setFallbackWorkflow: SetState<string>;
  setFallbackInputs: SetState<Job["inputs"]>;
  setStyleTags: LatestSetter<string[]>;
  setNegativeTags: LatestSetter<string[]>;
  styleTagsRef: { readonly current: string[] };
  negativeTagsRef: { readonly current: string[] };
  setSelectedGroupIds: SetState<string[]>;
  setCharacterLayout: SetState<"blend" | "side_by_side">;
  setPrompt: SetState<string>;
  setNegativePrompt: SetState<string>;
  setSteps: SetState<string>;
  setSeed: SetState<string>;
  setSeedMode: SetState<SeedMode>;
  setVariationStrength: SetState<string>;
  setVariationSeed: SetState<string>;
  setVariationSeedMode: SetState<SeedMode>;
  loadCurrentTagGroups: () => Promise<LoadedPromptEntries>;
  retouch: Pick<RetouchState, "setMode" | "restoreSource" | "setMask" | "setDenoise" | "setMaskDetailOn" | "setMaskDetail">;
  cast: Pick<Cast,
    | "setSelectedCharacterIds" | "selectedCharacterIdsRef" | "setDrafts" | "setCharacterWeights" | "setCharacterExtras"
    | "characterExtrasRef" | "setCharacterGroupIds" | "loadCurrentCharacters">;
};

/** The setters `restoreFromJob` calls: the form's own, for the fields every restore of a recorded job sets. */
export type RestoreSetters = Pick<ReuseRestoreDeps,
  | "setPresetName" | "setImageSize" | "setDenoise" | "setSource" | "setDetailOn" | "setDetailSteps" | "setRatingLevel"
  | "setRatingReused"> & {
  setMode: RetouchState["setMode"];
  restoreRetouchSource: RetouchState["restoreSource"];
  setRetouchMask: RetouchState["setMask"];
  setRetouchDenoise: RetouchState["setDenoise"];
  setMaskDetailOn: RetouchState["setMaskDetailOn"];
  setMaskDetail: RetouchState["setMaskDetail"];
};

/**
 * Puts back what a recorded job ran with that the form holds as a choice against the presets: the preset, the size, the
 * source image, the denoise strengths, Detail, Retouch with its mask and mask detail, and the content level. The preset is
 * the one the job names among `presets`, or none when it is no longer listed.
 */
export function restoreFromJob(job: Job, presets: Preset[], s: RestoreSetters) {
  const reusedPreset = presets.find((preset) => preset.name === job.preset);
  s.setPresetName(reusedPreset?.name ?? null);
  s.setImageSize(reusedImageSize(job, reusedPreset));
  s.setDenoise(reusedPreset?.img2img?.workflow === job.workflow && typeof job.inputs["denoise"] === "number"
    ? job.inputs["denoise"]
    : reusedPreset?.img2img?.denoise.default ?? null);
  s.setSource(reusableSource(job, presets));
  restoreDetail(job, reusedPreset, s);
  const restoreRetouch = isRetouchJob(job);
  s.setMode(restoreRetouch ? "retouch" : "create");
  s.restoreRetouchSource(restoreRetouch ? job : null, presets);
  const storedMask = maskRecord(job);
  s.setRetouchMask(restoreRetouch && storedMask !== null
    ? { kind: "earlier", job_id: job.id, coverage: storedMask.coverage }
    : null);
  s.setRetouchDenoise(restoreRetouch
    ? reusedPreset?.inpaint?.workflow === job.workflow && typeof job.inputs["denoise"] === "number"
      ? job.inputs["denoise"]
      : reusedPreset?.inpaint?.denoise.default ?? null
    : null);
  restoreMaskDetail(restoreRetouch ? job : null, reusedPreset, s);
  restoreRatingSettings(job, presets, s);
}

/** Puts back the mask detail a reused retouch job ran, or the preset's own settings with it off. */
export function restoreMaskDetail(settingsJob: Job | null, reusedPreset: Preset | undefined, s: Pick<RestoreSetters, "setMaskDetailOn" | "setMaskDetail">) {
  const options = reusedPreset?.mask_detail ?? null;
  const restored = settingsJob === null || options === null ? null : restoredMaskDetailValue(settingsJob, options);
  s.setMaskDetailOn(restored !== null);
  s.setMaskDetail(restored);
}

/** Puts back the detail a reused job's generation ran, or the preset's own settings with Detail off. */
function restoreDetail(settingsJob: Job, reusedPreset: Preset | undefined, s: Pick<RestoreSetters, "setDetailOn" | "setDetailSteps">) {
  const detail = reusedPreset?.detail ?? null;
  const restored = detail === null || settingsJob.workflow !== reusedPreset?.workflow
    ? null : restoredDetailSteps(settingsJob, detail);
  s.setDetailOn(restored !== null);
  s.setDetailSteps(restored ?? (detail === null ? null : [defaultDetailValue(detail)]));
}

function restoreRatingSettings(settingsJob: Job, availablePresets: Preset[], s: Pick<RestoreSetters, "setRatingLevel" | "setRatingReused">) {
  const recorded = settingsJob.settings;
  if (recorded === null || recorded === undefined) {
    s.setRatingLevel("safe");
    s.setRatingReused(true);
    return;
  }

  s.setRatingLevel(recorded.rating ?? "safe");
  const reusedPreset = availablePresets.find((preset) => preset.name === settingsJob.preset);
  s.setRatingReused(recorded.rating === null && Object.keys(reusedPreset?.rating ?? {}).length > 0);
}

/** Puts a recorded job's settings back into the Create form: for Reuse settings, Regenerate and Generate variations, and for the presets' arrival. */
export function useReuseRestore(deps: ReuseRestoreDeps) {
  const {
    presets, reusedSettings, reuseApplyVersion, regeneratingRef, setRegenerateStop, setRegenerateReading,
    setReuseGroupsPending, setReuseCastPending, setReuseGroupNotice, setReuseCastNotice, setPresetName, setImageSize,
    setDenoise, setSource, setDetailOn, setDetailSteps, setRatingLevel, setRatingReused, setFallbackWorkflow,
    setFallbackInputs, setStyleTags, setNegativeTags, styleTagsRef, negativeTagsRef, setSelectedGroupIds,
    setCharacterLayout, setPrompt, setNegativePrompt, setSteps, setSeed, setSeedMode, setVariationStrength,
    setVariationSeed, setVariationSeedMode, loadCurrentTagGroups,
  } = deps;
  const {
    setMode, restoreSource: restoreRetouchSource, setMask: setRetouchMask, setDenoise: setRetouchDenoise,
    setMaskDetailOn, setMaskDetail,
  } = deps.retouch;
  const {
    setSelectedCharacterIds, selectedCharacterIdsRef, setDrafts, setCharacterWeights, setCharacterExtras,
    characterExtrasRef, setCharacterGroupIds, loadCurrentCharacters,
  } = deps.cast;
  const restoreSetters: RestoreSetters = {
    setPresetName, setImageSize, setDenoise, setSource, setDetailOn, setDetailSteps, setRatingLevel, setRatingReused,
    setMode, restoreRetouchSource, setRetouchMask, setRetouchDenoise, setMaskDetailOn, setMaskDetail,
  };

  function applyReuseSettings(settingsJob: Job) {
    const applyVersion = ++reuseApplyVersion.current;
    setRegenerateStop(null);
    // A restore ends a Regenerate under way, which then sends nothing.
    regeneratingRef.current = null;
    setRegenerateReading(null);
    setReuseGroupsPending(false);
    setReuseCastPending(false);
    reusedSettings.current = settingsJob;
    restoreFromJob(settingsJob, presets, restoreSetters);
    setFallbackWorkflow(settingsJob.workflow);
    setFallbackInputs(settingsJob.inputs);
    setReuseGroupNotice(null);
    setReuseCastNotice(null);
    if (settingsJob.settings === null || settingsJob.settings === undefined) {
      setStyleTags([]);
      setNegativeTags([]);
      setSelectedGroupIds([]);
      setSelectedCharacterIds([]);
      setDrafts([]);
      setCharacterWeights({});
      setCharacterExtras({});
      setCharacterGroupIds({});
      setCharacterLayout("blend");
      setPrompt(inputText(settingsJob.inputs.prompt));
      setNegativePrompt(inputText(settingsJob.inputs.negative_prompt));
    } else {
      const recorded = settingsJob.settings;
      setStyleTags(recorded.style_tags);
      setNegativeTags(recorded.negative_tags);
      setPrompt(recorded.prompt);
      setNegativePrompt(recorded.negative_prompt);
      setSelectedGroupIds(restorePromptEntryIds(recorded.tag_groups.map((group) => group.id)));
      setSelectedCharacterIds([]);
      setDrafts([]);
      setCharacterWeights({});
      setCharacterExtras({});
      setCharacterGroupIds({});
      setCharacterLayout("blend");
      // The ids of the slots the cast check put back, which the group check needs to know where a slot group's tags can go.
      let castSettled: Promise<Set<string>> = Promise.resolve(new Set());
      if (recorded.version === 1 && recorded.character !== null) {
        const recordedCharacter = recorded.character;
        setReuseCastPending(true);
        void loadCurrentCharacters().then((currentCharacters) => {
          if (reuseApplyVersion.current !== applyVersion) return;
          const stillThere = currentCharacters.some((card) => card.id === recordedCharacter.id);
          setSelectedCharacterIds(stillThere ? [recordedCharacter.id] : []);
          setReuseCastNotice(stillThere
            ? null
            : {
                heading: { key: "generate.reuse.castChanged" },
                lines: [{ key: "generate.reuse.cardDeletedV1", params: { name: recordedCharacter.name } }],
              });
          setReuseCastPending(false);
        }).catch(() => {
          if (reuseApplyVersion.current !== applyVersion) return;
          setSelectedCharacterIds([]);
          setReuseCastPending(false);
        });
      } else if (recorded.version === 2 && recorded.characters.length > 0) {
        setReuseCastPending(true);
        castSettled = loadCurrentCharacters().then((currentCharacters) => {
          if (reuseApplyVersion.current !== applyVersion) return new Set<string>();
          const selected: string[] = [];
          const weights: Record<string, number> = {};
          const extras: Record<string, string> = {};
          const restoredDrafts: CharacterCard[] = [];
          const changed: Notice[] = [];
          for (const snapshot of recorded.characters) {
            // A recorded draft comes back as a draft from its own snapshot, so it is never missing.
            const current = snapshot.draft === true
              ? draftFromSnapshot(snapshot)
              : currentCharacters.find((card) => card.id === snapshot.id);
            if (current === undefined) {
              changed.push({
                key: "generate.reuse.cardDeleted",
                params: { name: recordedName(snapshot), tags: tagsOrNone(snapshot.tags), details: recordedSlotNote(snapshot) },
              });
              continue;
            }
            if (selected.length >= CHARACTER_SLOT_COUNT) {
              changed.push({
                key: "generate.reuse.cardNotSelected",
                params: {
                  name: recordedName(snapshot),
                  count: CHARACTER_SLOT_COUNT,
                  tags: tagsOrNone(snapshot.tags),
                  details: recordedSlotNote(snapshot),
                },
              });
              continue;
            }
            selected.push(current.id);
            weights[current.id] = normalizeCharacterWeight(snapshot.weight);
            extras[current.id] = snapshot.extra ?? "";
            if (snapshot.draft === true) {
              restoredDrafts.push(current);
              continue;
            }
            if (current.name !== snapshot.name || current.prompt_tags !== snapshot.tags) {
              const tags = { tags: tagsOrNone(snapshot.tags), currentTags: tagsOrNone(current.prompt_tags) };
              changed.push(current.name !== snapshot.name
                ? { key: "generate.reuse.cardRenamed", params: { name: snapshot.name, current: current.name, ...tags } }
                : { key: "generate.reuse.cardEdited", params: { name: snapshot.name, ...tags } });
            }
          }
          if (recorded.layout === "side_by_side" && selected.length !== CHARACTER_SLOT_COUNT) {
            changed.push({ key: "generate.reuse.layoutLine" });
          }
          setCharacterWeights(weights);
          setCharacterExtras(extras);
          setDrafts(restoredDrafts);
          setSelectedCharacterIds(selected);
          setCharacterLayout(
            recorded.layout === "side_by_side" && selected.length === CHARACTER_SLOT_COUNT
              ? "side_by_side"
              : "blend",
          );
          setReuseCastNotice(changed.length === 0
            ? null
            : {
                heading: { key: "generate.reuse.castChanged" },
                lines: changed,
              });
          setReuseCastPending(false);
          return new Set(selected);
        }).catch(() => {
          if (reuseApplyVersion.current !== applyVersion) return new Set<string>();
          // Unsaved characters come from the job itself, so they are restored even when the cards cannot be checked.
          const recordedDrafts = recorded.characters
            .filter((snapshot) => snapshot.draft === true)
            .slice(0, CHARACTER_SLOT_COUNT);
          const recordedCards = recorded.characters.filter((snapshot) => snapshot.draft !== true);
          setDrafts(recordedDrafts.map(draftFromSnapshot));
          setCharacterWeights(Object.fromEntries(recordedDrafts.map((snapshot) => [snapshot.id, normalizeCharacterWeight(snapshot.weight)])));
          setCharacterExtras(Object.fromEntries(recordedDrafts.map((snapshot) => [snapshot.id, snapshot.extra ?? ""])));
          setSelectedCharacterIds(recordedDrafts.map((snapshot) => snapshot.id));
          const sideBySideRestored = recorded.layout === "side_by_side" && recordedDrafts.length === CHARACTER_SLOT_COUNT;
          setCharacterLayout(sideBySideRestored ? "side_by_side" : "blend");
          const layoutNote: Notice | null = recorded.layout === "side_by_side" && !sideBySideRestored
            ? { key: "generate.reuse.layoutNote" }
            : null;
          setReuseCastPending(false);
          setReuseCastNotice(recordedCards.length === 0
            ? layoutNote === null ? null : { heading: layoutNote, lines: [] }
            : {
                heading: { key: "generate.reuse.castUnchecked" },
                lines: recordedCards.map((card) => ({
                  key: "generate.reuse.recordedCard",
                  params: { name: card.name, tags: tagsOrNone(card.tags) },
                })),
                ...(layoutNote === null ? {} : { note: layoutNote }),
              });
          return new Set(recordedDrafts.map((snapshot) => snapshot.id));
        });
      }
      const recordedCharacterGroups = recorded.version === 2
        ? recorded.characters.filter((card) => (card.tag_groups ?? []).length > 0)
        : [];
      if (recorded.tag_groups.length > 0 || recordedCharacterGroups.length > 0) {
        setReuseGroupsPending(true);
        const slotsRestored = recordedCharacterGroups.length > 0 ? castSettled : Promise.resolve(new Set<string>());
        void Promise.all([loadCurrentTagGroups(), slotsRestored]).then(([{ entries: currentGroups, packWarning }, restoredSlots]) => {
          if (reuseApplyVersion.current !== applyVersion) return;
          const changed: Notice[] = [];
          // A recorded pack module that is missing while the packs failed to load may still exist, so it is only named.
          const unchecked: Notice[] = [];
          // A group that cannot be selected as recorded gives its recorded tags back as plain tags:
          // a shared group to the list of its recorded kind, a slot group to that slot's extra tags.
          // They are added to what the fields hold now, which the user may have changed while the check ran,
          // so the limits and the notice follow what is actually added.
          const plain = { style: [...styleTagsRef.current], negative: [...negativeTagsRef.current] };
          const extras = new Map<string, string>();
          const restore = (
            snapshots: typeof recorded.tag_groups,
            owner: string | Notice | null,
            slotId: string | null,
          ): string[] => {
            const selected: string[] = [];
            const addBack = (snapshot: (typeof snapshots)[number]): Notice | null => {
              if (owner === null) return fallbackNotice(snapshot.kind, addToPlainList(plain[snapshot.kind], snapshot.tags));
              // A slot holds positive tags only, and a card that was not put back, or has left its slot while
              // the check ran, has nowhere to hold them.
              const inSlot = slotId !== null && restoredSlots.has(slotId) && selectedCharacterIdsRef.current.includes(slotId);
              if (slotId === null || !inSlot || snapshot.kind !== "style") return null;
              const extra = extras.get(slotId) ?? characterExtrasRef.current[slotId] ?? "";
              const { value, outcome } = addToExtra(extra, snapshot.tags);
              extras.set(slotId, value);
              return fallbackNotice("extra", outcome);
            };
            for (const snapshot of snapshots) {
              const group: string | Notice = owner === null
                ? snapshot.name
                : { key: "generate.reuse.groupFor", params: { name: snapshot.name, owner } };
              // A tag that is blank after trimming counts for nothing, here as in the fallback.
              const tags = tagsOrNone(snapshot.tags.map((tag) => tag.trim()).filter((tag) => tag !== "").join(", "));
              const current = currentGroups.find((candidate) => candidate.id === snapshot.id);
              if (current === undefined && packWarning !== null && snapshot.id.startsWith(PACK_ENTRY_ID_PREFIX)) {
                changed.push({ key: "generate.reuse.groupUnchecked", params: { group, tags } });
                unchecked.push({ key: "generate.reuse.recordedGroup", params: { group, tags } });
                continue;
              }
              if (current === undefined) {
                const fallback = addBack(snapshot);
                changed.push(fallback === null
                  ? { key: "generate.reuse.groupDeleted", params: { group, tags } }
                  : { key: "generate.reuse.groupDeletedFallback", params: { group, fallback } });
                continue;
              }
              // A group of the other kind would send its tags to the opposite prompt, and a slot applies Style groups only.
              if (current.kind !== snapshot.kind || (owner !== null && current.kind !== "style")) {
                const kind: string | Notice = hasMessage(`generate.reuse.kind.${current.kind}`) ? { key: `generate.reuse.kind.${current.kind}` } : current.kind;
                const fallback = addBack(snapshot);
                changed.push(fallback === null
                  ? { key: "generate.reuse.groupWrongKind", params: { group, current: current.name, kind, tags } }
                  : { key: "generate.reuse.groupWrongKindFallback", params: { group, current: current.name, kind, fallback } });
                continue;
              }
              selected.push(current.id);
              const edited = current.name !== snapshot.name
                || current.tags.length !== snapshot.tags.length
                || current.tags.some((tag, index) => tag !== snapshot.tags[index]);
              if (edited) {
                const currentTags = tagsOrNone(current.tags.join(", "));
                changed.push(current.name !== snapshot.name
                  ? { key: "generate.reuse.groupRenamed", params: { group, current: current.name, tags, currentTags } }
                  : { key: "generate.reuse.groupEdited", params: { group, tags, currentTags } });
              }
            }
            return selected;
          };
          setSelectedGroupIds(restore(recorded.tag_groups, null, null));
          const bySlot: Record<string, string[]> = {};
          for (const card of recordedCharacterGroups) bySlot[card.id] = restore(card.tag_groups ?? [], recordedName(card), card.id);
          setCharacterGroupIds(bySlot);
          // This follows the cast check's own restore, so the added tags go after the restored plain and extra tags.
          if (plain.style.length !== styleTagsRef.current.length) setStyleTags(plain.style);
          if (plain.negative.length !== negativeTagsRef.current.length) setNegativeTags(plain.negative);
          if (extras.size > 0) setCharacterExtras({ ...characterExtrasRef.current, ...Object.fromEntries(extras) });
          setReuseGroupNotice(changed.length === 0
            ? null
            : changed.length === unchecked.length
              ? { heading: { key: "generate.reuse.groupsUnchecked" }, lines: unchecked }
              : { heading: { key: "generate.reuse.groupsChanged" }, lines: changed });
        }).catch(() => {
          if (reuseApplyVersion.current !== applyVersion) return;
          setSelectedGroupIds([]);
          setCharacterGroupIds({});
          setReuseGroupNotice({
            heading: { key: "generate.reuse.groupsUnchecked" },
            lines: [
              ...recorded.tag_groups.map((group): Notice => ({
                key: "generate.reuse.recordedGroup",
                params: { group: group.name, tags: tagsOrNone(group.tags.join(", ")) },
              })),
              ...recordedCharacterGroups.flatMap((card) => (card.tag_groups ?? []).map((group): Notice => ({
                key: "generate.reuse.recordedGroup",
                params: {
                  group: { key: "generate.reuse.groupFor", params: { name: group.name, owner: recordedName(card) } },
                  tags: tagsOrNone(group.tags.join(", ")),
                },
              }))),
            ],
          });
        }).finally(() => {
          if (reuseApplyVersion.current === applyVersion) setReuseGroupsPending(false);
        });
      } else {
        setSelectedGroupIds([]);
      }
    }
    setSteps(inputText(settingsJob.inputs.steps));
    setSeed(inputText(settingsJob.inputs.seed));
    setSeedMode("fixed");
    // A job made with a variation comes back with its strength and its variation seed fixed; any other with none.
    const recordedStrength = settingsJob.inputs["variation_strength"];
    const recordedVariationSeed = settingsJob.inputs["variation_seed"];
    const varied = typeof recordedStrength === "number" && recordedStrength > 0 && typeof recordedVariationSeed === "number";
    setVariationStrength(varied ? String(recordedStrength) : "0");
    setVariationSeed(varied ? String(recordedVariationSeed) : "");
    setVariationSeedMode(varied ? "fixed" : "random");
  }

  return {
    /** The form once the presets have arrived while a reused job is held: its settings put back against the presets just read. */
    reapplyToPresets: (reused: Job, loaded: Preset[]) => restoreFromJob(reused, loaded, restoreSetters),
    restoreMaskDetail: (settingsJob: Job | null, reusedPreset: Preset | undefined) => restoreMaskDetail(settingsJob, reusedPreset, restoreSetters),
    applyReuseSettings,
  };
}
