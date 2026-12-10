import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { flushSync } from "react-dom";
import "./generate-panel.css";
import {
  Alert,
  Box,
  Button,
  List,
  Stack,
  Text,
} from "@mantine/core";
import {
  getPresets,
  type CharacterCard,
  type Job,
  type Preset,
} from "../api/client";
import { useLazyDrawer } from "./ui/useLazyDrawer";
import {
  preloadCharacterDrawer,
  preloadRetouchSurfaces,
  preloadTagGroupSelector,
} from "./lazySurfaces";
import {
  CHARACTER_SLOT_COUNT,
  CHARACTER_SLOT_LABELS,
} from "./character/slots";
import { appendTags } from "./tags/appendTags";
import { loadPromptEntries } from "./tags/loadPromptEntries";
import { type LoadedPromptEntries, type PromptEntry } from "./tags/promptPackEntries";
import {
  countSelected,
  slotIds,
  splitIds,
  viewIds,
  type SelectionLists,
} from "./tags/targetSelection";
import { CharacterDrawerSurface, MaskEditorSurface } from "./generate/CreateSurfaces";
import { useCreateSubmit } from "./generate/useCreateSubmit";
import { useReuseRestore } from "./generate/useReuseRestore";
import { TagsDrawer } from "./generate/TagsDrawer";
import { CharacterSlotsRow } from "./generate/CharacterSlotsRow";
import { ModeModelSection } from "./generate/ModeModelSection";
import { PromptField } from "./generate/PromptField";
import type { SeedMode } from "./generate/SeedField";
import { OutputSection, SettingsSection } from "./generate/SettingsSection";
import { NegativeSection, StyleTagsSection } from "./generate/StyleNegativeSection";
import { parseVariationStrength } from "./generate/VariationFields";
import { parseBatchCount } from "./generate/BatchCountField";
import {
  imageSizeError,
} from "./generate/imageSize";
import {
  type ImageSourceReference,
  type SourceImageValue,
} from "./generate/SourceImageField";
import { formatNotice, useI18n, type MessageKey, type Notice } from "../i18n";
import { GenerationQueueReportContext } from "./queue/GenerationQueueContext";
import { errorMessages } from "./requestError";
import {
  CreateDrawerContext,
  OpenCreateDrawerContext,
  RestoreCreateSubmitFocusContext,
} from "./CreateDrawerContext";
import { RetouchBlock } from "./retouch/RetouchBlock";
import { useRetouchState } from "./retouch/useRetouchState";
import type { TagsToAdd } from "./jobs/CreateRequestsContext";
import type { FiledImage } from "./jobs/FiledImage";
import { useLogReader, type JobLog } from "./jobs/jobLog";
import {
  defaultDetailValue, detailBlockedReason, type DetailValue,
} from "./detail/DetailFields";
import {
  presetLorasFor, sameLoras,
  type PresetLoras,
} from "./generate/repeatJob";
import {
  isVariationJob,
  DISABLED_IMG2IMG_PRESET_NOTICE,
  DISABLED_LORA_PRESET_NOTICE,
  NO_MODEL_NOTICE,
  NO_RETOUCH_NOTICE,
  type PendingRegenerate,
  type PreparedSubmit,
  type RegenerateSubmit,
} from "./generate/submitHelpers";
import { readContentLevel } from "./generate/contentLevel";
import { useLatestState } from "./generate/useLatestState";
import { useCharacterCast } from "./generate/useCharacterCast";
import { useActiveJobs } from "./queue/useActiveJobs";
import { useQueueCancel } from "./queue/useQueueCancel";
import { InlineQueue, QueueCancelDialogs } from "./queue/QueueCancelDialogs";
import { RepeatSubmitDialog } from "./generate/RepeatSubmitDialog";
import { inputText } from "./jobs/inputText";
import {
  defaultImageSize,
  REUSED_PARAM_LABELS,
  sameLoraSettings,
  type ImageSizeValue,
} from "./generate/reuseHelpers";
import { sourceForPreset } from "./generate/sourceHelpers";

export { fallbackRequestInputs, sourceForPreset } from "./generate/sourceHelpers";

const DEFAULT_PROMPT = "1girl, {characters}";
const SOURCE_PRESET_NOTICE: MessageKey = "generate.notice.sourcePreset";
const RETOUCH_LOADING_NOTICE: MessageKey = "generate.notice.retouchLoading";
const DISABLED_RETOUCH_PRESET_NOTICE: MessageKey = "generate.notice.disabledRetouch";
/** The strength a Generate variations press sets when the job had none. */
const VARIATIONS_STRENGTH = "0.25";
/** The images a Generate variations press asks for. */
const VARIATIONS_IMAGES = "4";
const PRESET_CHANGE_NOTICES = new Set<MessageKey>([
  SOURCE_PRESET_NOTICE,
  DISABLED_IMG2IMG_PRESET_NOTICE,
  DISABLED_LORA_PRESET_NOTICE,
  DISABLED_RETOUCH_PRESET_NOTICE,
]);

type GeneratePanelProps = {
  /** Jobs the gallery has trashed or deleted, as a log so that none reported together is missed. */
  deletedJobIds?: JobLog<string>;
  onJobDeleted?: (id: string) => void;
  onJobSettled?: (job: Job) => void;
  onImageFiled?: (image: FiledImage) => void;
  reuse?: Job | null;
  onReuseConsumed?: (consumed: Job) => void;
  /** A job to regenerate: its settings restored as Reuse settings does, with a random seed, and submitted. */
  regenerate?: Job | null;
  onRegenerateConsumed?: (consumed: Job) => void;
  /** A job to generate variations of: Reuse settings with its seed fixed and a variation strength, as Images of 4. */
  variations?: Job | null;
  onVariationsConsumed?: (consumed: Job) => void;
  useSource?: ImageSourceReference | null;
  onUseSourceConsumed?: (consumed: ImageSourceReference) => void;
  retouchFromViewer?: ImageSourceReference | null;
  onRetouchFromViewerConsumed?: (consumed: ImageSourceReference) => void;
  /** Tags from the Reverse tags tool, appended to Prompt or to Negative prompt; the form is neither opened nor focused. */
  addTags?: TagsToAdd | null;
  onAddTagsConsumed?: (consumed: TagsToAdd) => void;
  /** A job created elsewhere, as by the viewer's Detail form, which the queue then follows. */
  receivedJob?: Job | null;
  onReceivedJobConsumed?: (consumed: Job) => void;
  /** The presets each time they are read, for the other parts of the page that need them. */
  onPresetsLoaded?: (presets: Preset[]) => void;
  /** Whether the selected preset has a retouch workflow, for the viewer's Retouch; true until that is known. */
  onRetouchOffered?: (offered: boolean) => void;
};

export default function GeneratePanel({
  deletedJobIds,
  onJobSettled,
  onJobDeleted,
  onImageFiled,
  reuse = null,
  onReuseConsumed,
  regenerate = null,
  onRegenerateConsumed,
  variations = null,
  onVariationsConsumed,
  useSource = null,
  onUseSourceConsumed,
  retouchFromViewer = null,
  onRetouchFromViewerConsumed,
  addTags = null,
  onAddTagsConsumed,
  receivedJob = null,
  onReceivedJobConsumed,
  onPresetsLoaded,
  onRetouchOffered,
}: GeneratePanelProps) {
  const { t } = useI18n();
  const reportQueue = useContext(GenerationQueueReportContext);
  const closeCreateDrawer = useContext(CreateDrawerContext);
  const restoreCreateSubmitFocus = useContext(RestoreCreateSubmitFocusContext);
  const openCreateDrawer = useContext(OpenCreateDrawerContext);
  const openCreateDrawerRef = useRef(openCreateDrawer);
  openCreateDrawerRef.current = openCreateDrawer;
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const submitButtonRef = useRef<HTMLButtonElement>(null);
  const [restoreGenerateFocusAfterPost, setRestoreGenerateFocusAfterPost] = useState<boolean | null>(null);
  // A fixed-seed submit that would repeat the newest job, waiting for the user's answer.
  const [repeatSubmit, setRepeatSubmitState] = useState<PreparedSubmit | null>(null);
  const repeatSubmitRef = useRef<PreparedSubmit | null>(null);
  const setRepeatSubmit = (next: PreparedSubmit | null) => {
    repeatSubmitRef.current = next;
    setRepeatSubmitState(next);
  };
  const mountedRef = useRef(false);
  const [errors, setErrors] = useState<Notice[]>([]);
  const { activeJobs, readFailure, setActiveJobs, activeJobsRef, deletedIds, deletedCallback, receiveJob, startPolling } = useActiveJobs({
    mountedRef, onJobSettled, onJobDeleted, onImageFiled,
  });
  const sortedActiveJobs = useMemo(() => [...activeJobs].sort((a, b) => a.created_at.localeCompare(b.created_at)), [activeJobs]);
  const {
    cancelId, setCancelId, cancelling, selectedQueueIds, setSelectedQueueIds, batchCancelIds, batchRunning, batchNotice, cancelFailures,
    setBatchNotice, batchOpenerRef, batchFallbackRef, batchFocusPending, queueHeadingRef, queueReport,
    forgetDeletedJob, cancelGeneration, closeBatchCancel, cancelBatch,
  } = useQueueCancel({
    mountedRef, jobs: sortedActiveJobs, readFailure, setActiveJobs, activeJobsRef, deletedIds, deletedCallback, receiveJob,
  });

  useLayoutEffect(() => {
    if (submitting || restoreGenerateFocusAfterPost === null) return;
    restoreCreateSubmitFocus(submitButtonRef.current, restoreGenerateFocusAfterPost);
    setRestoreGenerateFocusAfterPost(null);
  }, [submitting, restoreGenerateFocusAfterPost, restoreCreateSubmitFocus]);
  useEffect(() => {
    reportQueue?.(queueReport);
    // queueReport is rebuilt every render; these are what change it.
  }, [reportQueue, activeJobs, selectedQueueIds, batchCancelIds, batchRunning, batchNotice, cancelFailures, readFailure]);
  useEffect(() => () => reportQueue?.(null), [reportQueue]);
  const [prompt, setPrompt] = useState(DEFAULT_PROMPT);
  const characterDrawer = useLazyDrawer();
  const [negativeOpen, setNegativeOpen] = useState(false);
  const [styleTagsOpen, setStyleTagsOpen] = useState(false);
  const [imageInputOpen, setImageInputOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const tagsDrawer = useLazyDrawer(reuse !== null);
  const [maskEditorLoaded, setMaskEditorLoaded] = useState(false);
  const [retouchEntryAsk, setRetouchEntryAsk] = useState(false);
  const [tagTarget, setTagTarget] = useState<string>("shared");
  const [characterLayout, setCharacterLayout] = useState<"blend" | "side_by_side">("blend");
  const [negativePrompt, setNegativePrompt] = useState("");
  const [seed, setSeed] = useState("");
  const [seedMode, setSeedMode] = useState<SeedMode>("random");
  const [variationStrength, setVariationStrength] = useState("0");
  const [variationSeed, setVariationSeed] = useState("");
  const [variationSeedMode, setVariationSeedMode] = useState<SeedMode>("random");
  const [steps, setSteps] = useState("25");
  const [batchCount, setBatchCount] = useState("1");
  const [presets, setPresets] = useState<Preset[]>([]);
  const [presetsLoading, setPresetsLoading] = useState(true);
  const [presetName, setPresetName] = useState<string | null>(null);
  const [imageSize, setImageSize] = useState<ImageSizeValue>({ width: "", height: "" });
  const [styleTags, setStyleTags, styleTagsRef] = useLatestState<string[]>([]);
  const [negativeTags, setNegativeTags, negativeTagsRef] = useLatestState<string[]>([]);
  const [tagGroups, setTagGroups] = useState<PromptEntry[]>([]);
  const [tagGroupsLoaded, setTagGroupsLoaded] = useState(false);
  const [tagPackWarning, setTagPackWarning] = useState<Notice | null>(null);
  const [selectedGroupIds, setSelectedGroupIds] = useState<string[]>([]);
  const [source, setSource] = useState<SourceImageValue | null>(null);
  // Detail is off until it is switched on; it lasts while the page does and is never stored, so a reload
  // starts without the extra redraw stage.
  const [detailOn, setDetailOn] = useState(false);
  const [detailSteps, setDetailSteps] = useState<DetailValue[] | null>(null);
  const presetsLoadedCallback = useRef(onPresetsLoaded);
  presetsLoadedCallback.current = onPresetsLoaded;
  const retouchOfferedCallback = useRef(onRetouchOffered);
  retouchOfferedCallback.current = onRetouchOffered;
  const [denoise, setDenoise] = useState<number | null>(null);
  const [ratingLevel, setRatingLevel] = useState(readContentLevel);
  const [ratingReused, setRatingReused] = useState(false);
  const [presetLoadAttempt, setPresetLoadAttempt] = useState(0);
  const stepsEdited = useRef(false);
  const [presetError, setPresetError] = useState<Notice[] | null>(null);
  const [fallbackWorkflow, setFallbackWorkflow] = useState("txt2img");
  const [fallbackInputs, setFallbackInputs] = useState<Job["inputs"]>({});
  const reusedSettings = useRef<Job | null>(null);
  const tagGroupsLoad = useRef<Promise<LoadedPromptEntries> | null>(null);
  const reuseApplyVersion = useRef(0);
  const reuseGroupsPendingRef = useRef(false);
  const [reuseGroupsPending, setReuseGroupsPendingState] = useState(false);
  function setReuseGroupsPending(pending: boolean) {
    reuseGroupsPendingRef.current = pending;
    setReuseGroupsPendingState(pending);
  }
  const reuseCastPendingRef = useRef(false);
  const [reuseCastPending, setReuseCastPendingState] = useState(false);
  function setReuseCastPending(pending: boolean) {
    reuseCastPendingRef.current = pending;
    setReuseCastPendingState(pending);
  }
  // The Regenerate under way, from its press until it has been handed to the submit or has stopped, which holds
  // off other presses; the state wakes the effect that decides once the restore has settled.
  const regeneratingRef = useRef<PendingRegenerate | null>(null);
  const [regenerating, setRegenerating] = useState<PendingRegenerate | null>(null);
  // The Regenerate the next submit is for.
  const regenerateSubmitRef = useRef<RegenerateSubmit | null>(null);
  // The lines under the notice that the last Regenerate stopped and sent nothing, or null without that notice.
  const [regenerateStop, setRegenerateStop] = useState<Notice[] | null>(null);
  const [presetInfoOpen, setPresetInfoOpen] = useState(false);
  const characterGuidanceId = useId();
  const detailHintId = useId();
  // Set by a press that opens Settings, so the fields it shows are scrolled into view once they have opened.
  const settingsScrollPending = useRef(false);
  const settingsFieldsRef = useRef<HTMLDivElement>(null);
  /**
   * Settings sits at the end of the form, so the fields it opens are below the visible part of it: once they have opened,
   * they are scrolled into the form's view, smoothly unless the viewer asks for reduced motion.
   */
  function showSettingsFields() {
    const fields = settingsFieldsRef.current;
    if (!settingsScrollPending.current || !settingsOpen || fields === null) return;
    settingsScrollPending.current = false;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    fields.scrollIntoView?.({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
  }
  /** A stopped Regenerate stays visible until dismissed or a later submit or restore takes over. */
  function stopRegenerate(lines: Notice[], focusInvalid = false) {
    setRegenerateStop(lines);
    // The stop notice is in the form, which a viewer who sees nothing of it must be shown: from 64em that opens the panel.
    openCreateDrawerRef.current(focusInvalid ? "regenerate-invalid" : undefined);
  }
  /** The Regenerate is done with, so a later press is taken again. */
  function endRegenerate(pending: PendingRegenerate) {
    if (regeneratingRef.current !== pending) return;
    regeneratingRef.current = null;
    setRegenerateReading(null);
  }
  // The Regenerate whose presets read is under way: Generate is held, with its reason, until it ends.
  const [regenerateReading, setRegenerateReading] = useState<PendingRegenerate | null>(null);
  const regenerateReadingRef = useRef<PendingRegenerate | null>(null);
  regenerateReadingRef.current = regenerateReading;
  const handledRetouchFromViewer = useRef<ImageSourceReference | null>(null);
  const [reuseGroupNotice, setReuseGroupNotice] = useState<{ heading: Notice; lines: Notice[] } | null>(null);
  const [removedCardNote, setRemovedCardNote] = useState<Notice | null>(null);
  useEffect(() => {
    if (reuse !== null) tagsDrawer.load();
  }, [reuse]);
  const selectedPreset = presets.find((preset) => preset.name === presetName);
  const retouchState = useRetouchState(selectedPreset, presets);
  const {
    mode,
    setMode,
    source: retouchSource,
    setSource: setRetouchSource,
    setExtendedSource: setExtendedRetouchSource,
    sourceOrigin: retouchSourceOrigin,
    mask: retouchMask,
    setMask: setRetouchMask,
    setDenoise: setRetouchDenoise,
    editorOpen: maskEditorOpen,
    setEditorOpen: setMaskEditorOpen,
    sourceUrl: retouchSourceUrl,
    maskUrl: retouchMaskUrl,
    maskCoverage: retouchMaskCoverage,
    denoiseValue: retouchDenoiseValue,
    maskDetailOn,
    setMaskDetailOn,
    setMaskDetail,
    maskDetailValue,
  } = retouchState;
  useEffect(() => {
    if (maskEditorOpen) setMaskEditorLoaded(true);
  }, [maskEditorOpen]);
  useEffect(() => {
    if (mode === "retouch") preloadRetouchSurfaces();
  }, [mode]);

  function openCharacterDrawer(opener: HTMLElement) {
    preloadCharacterDrawer();
    characterDrawer.open(opener);
  }

  function openTagGroups(opener: HTMLElement) {
    preloadTagGroupSelector();
    tagsDrawer.open(opener);
  }

  function openMaskEditor() {
    setMaskEditorLoaded(true);
    setMaskEditorOpen(true);
  }
  const sizeErrors: { width: Notice | null; height: Notice | null } | null =
    selectedPreset?.size == null ? null : imageSizeError(imageSize, selectedPreset.size);
  const sizeError = source === null
    ? sizeErrors?.width ?? sizeErrors?.height ?? null
    : null;
  const noModelDeployed = !presetsLoading && presetError === null && presets.length === 0;
  const selectedDetail = selectedPreset?.detail ?? null;
  // Detail goes with a text-to-image generation only; a chosen source image puts it aside.
  const detailSent = mode === "create" && detailOn && selectedDetail !== null && source === null && detailSteps !== null;
  const detailBlocked = detailSent ? detailBlockedReason(selectedDetail, detailSteps) : null;
  // Without any model there is no retouch workflow to miss; the empty state says what to do.
  const modeSwitchNotice = presetsLoading
    ? RETOUCH_LOADING_NOTICE
    : noModelDeployed ? null : selectedPreset?.inpaint == null ? NO_RETOUCH_NOTICE : null;
  const retouchBlockedReason = noModelDeployed
    ? NO_MODEL_NOTICE
    : selectedPreset?.inpaint == null
      ? mode === "retouch" && reusedSettings.current?.settings?.mode === "retouch"
        ? DISABLED_RETOUCH_PRESET_NOTICE
        : modeSwitchNotice ?? NO_RETOUCH_NOTICE
      : retouchSource === null
        ? "generate.notice.chooseSource"
        : retouchMask === null ? "generate.notice.paintMask" : null;
  // Variation is offered for text-to-image generation by a preset whose workflow has the two inputs; a source
  // image, which runs the preset's image-to-image workflow, and Retouch run workflows the preset does not describe.
  const variationOffered = mode === "create" && selectedPreset?.variation != null && source === null;
  // The preset's own bounds: the strength the contract takes, and a variation seed no larger than a safe integer
  // as well, which is as large as a JSON number holds exactly.
  const strengthBounds = {
    min: selectedPreset?.variation?.strength.min ?? 0,
    max: selectedPreset?.variation?.strength.max ?? 1,
  };
  const variationSeedMax = Math.min(selectedPreset?.variation?.seed.max ?? Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
  const variationStrengthValue = parseVariationStrength(variationStrength, strengthBounds);
  const variationActive = variationOffered && variationStrengthValue !== null && variationStrengthValue > 0;
  const ratingMap = selectedPreset?.rating ?? {};
  const ratingTags = ratingReused ? undefined : ratingMap[ratingLevel];
  const reuseParams = selectedPreset?.workflow === fallbackWorkflow
    ? selectedPreset.params
    : selectedPreset?.img2img?.workflow === fallbackWorkflow
      ? selectedPreset.img2img.params
      : {};
  const reusedParams = selectedPreset !== undefined && Object.keys(reuseParams).length > 0
    ? Object.fromEntries(Object.keys(reuseParams)
      .filter((key) => Object.hasOwn(fallbackInputs, key))
      .map((key) => [key, fallbackInputs[key]]))
    : {};
  const reusedDenoise = selectedPreset?.img2img?.workflow === fallbackWorkflow
    && typeof fallbackInputs["denoise"] === "number"
    ? fallbackInputs["denoise"]
    : null;
  const reusedCaptionParts = Object.entries(reusedParams)
    // Denoise has its own part below, shown only while a source is present, so a preset parameter of that name is not listed twice.
    .filter(([key]) => key !== "steps" && key !== "seed" && key !== "denoise")
    .map(([key, value]) => {
      const label = Object.hasOwn(REUSED_PARAM_LABELS, key) ? REUSED_PARAM_LABELS[key] : undefined;
      return label === undefined ? `${key} ${inputText(value)}` : t(label, { value: inputText(value) });
    });
  if (source !== null && reusedDenoise !== null) {
    reusedCaptionParts.push(t("generate.reused.denoise", { value: inputText(reusedDenoise) }));
  }
  const reusedCaption = reusedCaptionParts.join(t("common.listSeparator"));
  const reusedLorasDiffer = selectedPreset !== undefined && reusedSettings.current !== null
    && !sameLoraSettings(reusedSettings.current.inputs["loras"], selectedPreset?.loras);

  const loadCurrentTagGroups = useCallback((): Promise<LoadedPromptEntries> => {
    if (tagGroupsLoad.current !== null) return tagGroupsLoad.current;
    const request = loadPromptEntries()
      .then((loaded) => {
        setTagGroups(loaded.entries);
        setTagGroupsLoaded(true);
        setTagPackWarning(loaded.packWarning);
        return loaded;
      })
      .finally(() => {
        if (tagGroupsLoad.current === request) tagGroupsLoad.current = null;
      });
    tagGroupsLoad.current = request;
    return request;
  }, []);
  const [reuseCastNotice, setReuseCastNotice] = useState<{
    heading: Notice;
    lines: Notice[];
    /** A line that is not one of the listed cards, shown after the list. */
    note?: Notice;
  } | null>(null);

  const cast = useCharacterCast({ tagGroups, setCharacterDrawerLoaded: characterDrawer.load, setRemovedCardNote });
  const {
    characters, selectedCharacterIds, drafts, characterWeights, setCharacterWeights, characterExtras, setCharacterExtras,
    characterGroupIds, setCharacterGroupIds, loadCurrentCharacters, toggleCharacter, swapCharacters, addDraft, editDraft,
    castAtSubmit,
  } = cast;

  useEffect(() => {
    void loadCurrentCharacters().catch(() => {});
  }, []);

  const { reapplyToPresets, restoreMaskDetail, applyReuseSettings } = useReuseRestore({
    presets, reusedSettings, reuseApplyVersion, regeneratingRef, setRegenerateStop, setRegenerateReading,
    setReuseGroupsPending, setReuseCastPending, setReuseGroupNotice, setReuseCastNotice, setPresetName, setImageSize,
    setDenoise, setSource, setDetailOn, setDetailSteps, setRatingLevel, setRatingReused, setFallbackWorkflow,
    setFallbackInputs, setStyleTags, setNegativeTags, styleTagsRef, negativeTagsRef, setSelectedGroupIds,
    setCharacterLayout, setPrompt, setNegativePrompt, setSteps, setSeed, setSeedMode, setVariationStrength,
    setVariationSeed, setVariationSeedMode, loadCurrentTagGroups,
    retouch: retouchState,
    cast,
  });

  const selectedCharacters = selectedCharacterIds
    .map((id) => characters.find((card) => card.id === id) ?? drafts.find((draft) => draft.id === id))
    .filter((card): card is CharacterCard => card !== undefined);
  const isDraft = (card: CharacterCard) => drafts.some((draft) => draft.id === card.id);
  const sideBySideBlocked = sourceForPreset(source, selectedPreset) !== null;
  const sideBySideActive = mode === "create"
    && characterLayout === "side_by_side"
    && selectedCharacters.length === CHARACTER_SLOT_COUNT
    && !sideBySideBlocked;
  const tagSlotIndex = CHARACTER_SLOT_LABELS.findIndex((label) => label === tagTarget);
  // The character the Tags drawer's groups go to, or undefined for the shared prompt; a target whose slot is empty counts as shared.
  const tagCard = tagSlotIndex >= 0 ? selectedCharacters[tagSlotIndex] : undefined;
  useEffect(() => {
    if (tagTarget !== "shared" && tagCard === undefined) setTagTarget("shared");
  }, [tagTarget, tagCard]);
  const groupLists: SelectionLists = { shared: selectedGroupIds, slots: characterGroupIds };
  const groupViewIds = viewIds(groupLists, tagGroups, tagCard?.id ?? null);
  function setGroupViewIds(next: string[]) {
    const lists = splitIds(groupLists, tagGroups, tagCard?.id ?? null, next);
    setSelectedGroupIds(lists.shared);
    setCharacterGroupIds(lists.slots);
  }
  // Once the groups are loaded, an id that no longer matches one is not counted; before that every id counts.
  const knownGroupIds = tagGroupsLoaded ? new Set(tagGroups.map((group) => group.id)) : undefined;
  const countKnown = (ids: readonly string[]) => knownGroupIds === undefined ? ids.length : ids.filter((id) => knownGroupIds.has(id)).length;
  const selectedGroupCount = countSelected(groupLists, selectedCharacters.map((card) => card.id), knownGroupIds);
  const tagTargetCounts = new Map<string, number>([
    ["shared", countKnown(selectedGroupIds)],
    ...selectedCharacters.map((card, index): [string, number] => [
      CHARACTER_SLOT_LABELS[index]!,
      countKnown(slotIds(groupLists, card.id)),
    ]),
  ]);

  useLogReader(deletedJobIds, (ids) => {
    for (const id of ids) {
      deletedIds.current.add(id);
      activeJobsRef.current.delete(id);
    }
    setActiveJobs([...activeJobsRef.current.values()]);
  });

  // Focus goes back to the control that opened the confirmation, or, once that has left with the
  // jobs it named, to the heading of the queue that opened it: the inline queue's or the popover's.
  useEffect(() => {
    if (batchCancelIds !== null || !batchFocusPending.current) return;
    batchFocusPending.current = false;
    const opener = batchOpenerRef.current;
    batchOpenerRef.current = null;
    const target = [opener, ...batchFallbackRef.current()]
      .find((element) => element?.isConnected && !(element instanceof HTMLButtonElement && element.disabled));
    target?.focus();
  }, [batchCancelIds]);

  // A selection holds only jobs still queued: one that starts running, settles or is deleted leaves it.
  useEffect(() => {
    setSelectedQueueIds((previous) => {
      const next = new Set([...previous].filter((id) => activeJobsRef.current.get(id)?.state === "queued"));
      return next.size === previous.size ? previous : next;
    });
    if (activeJobs.length === 0) setBatchNotice(null);
  }, [activeJobs]);

  useEffect(() => startPolling(forgetDeletedJob), []);

  // Tags the Reverse tags tool adds. The form is never opened or focused for them: they wait in its state until it is next seen.
  useEffect(() => {
    if (addTags === null) return;
    onAddTagsConsumed?.(addTags);
    if (addTags.field === "prompt") {
      setPrompt((current) => appendTags(current, addTags.tags));
    } else {
      setNegativePrompt((current) => appendTags(current, addTags.tags));
      setNegativeOpen(true);
    }
  }, [addTags, onAddTagsConsumed]);

  useEffect(() => {
    if (reuse === null) {
      return;
    }
    onReuseConsumed?.(reuse);
    openCreateDrawerRef.current();
    applyReuseSettings(reuse);
  }, [reuse, onReuseConsumed]);

  // Generate variations is Reuse settings with the seed kept, a strength above 0 and a new variation seed for each
  // of four images; like Reuse settings it fills the form and posts nothing.
  useEffect(() => {
    if (variations === null) return;
    onVariationsConsumed?.(variations);
    openCreateDrawerRef.current();
    applyReuseSettings(variations);
    setSeedMode("fixed");
    const recordedStrength = variations.inputs["variation_strength"];
    setVariationStrength(typeof recordedStrength === "number" && recordedStrength > 0 ? String(recordedStrength) : VARIATIONS_STRENGTH);
    setVariationSeed("");
    setVariationSeedMode("random");
    setBatchCount(VARIATIONS_IMAGES);
    setSettingsOpen(true);
  }, [variations, onVariationsConsumed]);

  useEffect(() => {
    if (regenerate === null) return;
    // These are one-shot requests from the gallery. Clear them before starting, including when
    // another submit is already under way, so a responsive remount cannot replay the action.
    onRegenerateConsumed?.(regenerate);
    const closeOnSuccess = openCreateDrawerRef.current("regenerate");
    // A press while a submit, its repeat confirmation, a restore's checks or another Regenerate is under way
    // adds nothing, so one Regenerate submits once; the form shows what is under way.
    // A Regenerate reading the presets is taken over, as Reuse settings takes it over, since a read that never
    // answers would hold it, and Generate, for good.
    const pendingBeforeRead = regeneratingRef.current !== null && regeneratingRef.current !== regenerateReadingRef.current;
    if (pendingBeforeRead || submittingRef.current || repeatSubmitRef.current !== null
      || reuseGroupsPendingRef.current || reuseCastPendingRef.current) return;
    applyReuseSettings(regenerate);
    // Another variation of the same image keeps the job's seed and varies the variation seed; any other job gets a
    // new random seed.
    const varied = isVariationJob(regenerate);
    setSeedMode(varied ? "fixed" : "random");
    if (varied) setVariationSeedMode("random");
    const pending = { job: regenerate, applyVersion: reuseApplyVersion.current, closeOnSuccess };
    regeneratingRef.current = pending;
    setRegenerating(pending);
  }, [regenerate, onRegenerateConsumed]);

  // Once the restore has settled, with the presets loaded and the checks done, Regenerate stops when the restore
  // reported anything, and otherwise confirms the job's LoRAs and submits, so nothing that differs from the job is sent.
  useEffect(() => {
    const pending = regenerating;
    if (pending === null || presetsLoading || reuseGroupsPending || reuseCastPending) return;
    setRegenerating(null);
    // A later Reuse settings replaced the restore.
    if (reuseApplyVersion.current !== pending.applyVersion) {
      endRegenerate(pending);
      return;
    }
    const presetMissing = pending.job.preset !== null && selectedPreset === undefined;
    if (presetMissing || reuseGroupNotice !== null || reuseCastNotice !== null || reusedLorasDiffer) {
      stopRegenerate(presetMissing
        ? [{ key: "generate.regenerate.presetMissing", params: { preset: pending.job.preset! } }]
        : []);
      endRegenerate(pending);
      return;
    }
    void confirmRegenerate(pending);
  }, [regenerating, presetsLoading, reuseGroupsPending, reuseCastPending]);

  /**
   * Reads the presets again, as the api applies the LoRAs of its own catalog when the job is posted, which may have
   * changed since the form loaded them, and submits through the form as Generate does when the job's preset is
   * still listed with the LoRAs the job recorded. A failed read stops too, since nothing can then confirm them.
   */
  async function confirmRegenerate(pending: PendingRegenerate) {
    const current = () => mountedRef.current && reuseApplyVersion.current === pending.applyVersion;
    regenerateReadingRef.current = pending;
    setRegenerateReading(pending);
    let presetLoras: PresetLoras | null;
    let fresh: Preset[];
    try {
      fresh = await getPresets();
      presetLoras = presetLorasFor(pending.job.preset, fresh);
    } catch {
      if (current()) stopRegenerate([{ key: "generate.regenerate.presetsUnread" }]);
      endRegenerate(pending);
      return;
    }
    if (!current()) {
      endRegenerate(pending);
      return;
    }
    const form = submitButtonRef.current?.form ?? null;
    const freshPreset = fresh.find((preset) => preset.name === pending.job.preset);
    // The workflow the preset would run for the job now: its image-to-image one for a job with a source image.
    const freshWorkflow = freshPreset === undefined ? null
      : Object.hasOwn(pending.job.inputs, "source_image") ? freshPreset.img2img?.workflow ?? null : freshPreset.workflow;
    if (presetLoras === null) {
      stopRegenerate([{ key: "generate.regenerate.presetMissing", params: { preset: pending.job.preset! } }]);
    } else if (!sameLoras(presetLoras, pending.job.inputs["loras"])) {
      stopRegenerate([{ key: "generate.reused.lorasDiffer" }]);
    } else if (freshPreset !== undefined && freshWorkflow !== pending.job.workflow) {
      stopRegenerate([{ key: "generate.regenerate.workflowChanged", params: { preset: freshPreset.name } }]);
    } else if (form === null || submittingRef.current || repeatSubmitRef.current !== null) {
      stopRegenerate([]);
    } else {
      regenerateSubmitRef.current = { job: pending.job, presetLoras, closeOnSuccess: pending.closeOnSuccess };
      endRegenerate(pending);
      // The form builds the request on the presets just read, not the copy it loaded, so its workflow, parameters,
      // size limits and content tags are the api's own; the comparison with the job then stops what changed.
      flushSync(() => setPresets(fresh));
      form.requestSubmit();
      // The submit takes the request at once; one still here never reached it, as when the browser's own
      // validation blocked it, and the field then shows why.
      if (regenerateSubmitRef.current !== null) {
        regenerateSubmitRef.current = null;
        stopRegenerate([], true);
      }
      return;
    }
    endRegenerate(pending);
  }

  useEffect(() => {
    if (useSource === null) return;
    onUseSourceConsumed?.(useSource);
    openCreateDrawerRef.current();
    if (selectedPreset?.img2img == null) {
      setErrors([{ key: SOURCE_PRESET_NOTICE }]);
      return;
    }
    setErrors([]);
    setSource(useSource);
  }, [useSource, onUseSourceConsumed]);

  // The question belongs to Retouch mode: a flag set while the form is in another mode (a refused request) is dropped,
  // so it cannot ask later. A request sets the flag and the mode together, so it is not affected.
  useEffect(() => {
    if (mode !== "retouch" && retouchEntryAsk) setRetouchEntryAsk(false);
  }, [mode, retouchEntryAsk]);

  useEffect(() => {
    if (retouchFromViewer === null) {
      handledRetouchFromViewer.current = null;
      return;
    }
    if (presetsLoading || handledRetouchFromViewer.current === retouchFromViewer) return;
    handledRetouchFromViewer.current = retouchFromViewer;
    onRetouchFromViewerConsumed?.(retouchFromViewer);
    openCreateDrawerRef.current();
    if (selectedPreset?.inpaint == null) {
      setErrors([{ key: NO_RETOUCH_NOTICE }]);
      return;
    }
    setErrors([]);
    setMode("retouch");
    setRetouchSource(retouchFromViewer);
    setRetouchMask(null);
    setRetouchDenoise(selectedPreset.inpaint.denoise.default);
    restoreMaskDetail(null, selectedPreset);
    // Paint a mask or extend: the form asks before either opens (owner D8).
    preloadRetouchSurfaces();
    setRetouchEntryAsk(true);
  }, [retouchFromViewer, presetsLoading, onRetouchFromViewerConsumed]);

  useEffect(() => {
    if (source !== null) setImageInputOpen(true);
  }, [source]);

  useEffect(() => {
    if (receivedJob === null) return;
    receiveJob(receivedJob);
    onReceivedJobConsumed?.(receivedJob);
  }, [receivedJob, onReceivedJobConsumed]);

  useEffect(() => {
    presetsLoadedCallback.current?.(presets);
  }, [presets]);

  // The viewer's Retouch is offered until the presets are read and the selected one has no retouch workflow.
  const retouchOffered = presetsLoading || presetError !== null || selectedPreset?.inpaint != null;
  useEffect(() => {
    retouchOfferedCallback.current?.(retouchOffered);
  }, [retouchOffered]);

  useEffect(() => {
    let active = true;
    setPresetsLoading(true);
    void getPresets()
      .then((loaded) => {
        if (!active) return;
        setPresets(loaded);
        setPresetsLoading(false);
        setPresetError(null);
        const reused = reusedSettings.current;
        if (reused !== null) {
          reapplyToPresets(reused, loaded);
        } else {
          const initial = loaded.find((preset) => preset.default);
          setPresetName(initial?.name ?? null);
          setImageSize(defaultImageSize(initial));
          setDenoise(initial?.img2img?.denoise.default ?? null);
          setRetouchDenoise(initial?.inpaint?.denoise.default ?? null);
          setDetailSteps(initial?.detail == null ? null : [defaultDetailValue(initial.detail)]);
          setStyleTags(initial?.style_tags ?? []);
          setNegativeTags(initial?.negative_tags ?? []);
          if (initial !== undefined && !stepsEdited.current) setSteps(inputText(initial.params.steps));
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setPresetsLoading(false);
          setPresetError(errorMessages(error));
        }
      });
    return () => { active = false; };
  }, [presetLoadAttempt]);

  function selectPreset(name: string | null) {
    setErrors((current) => current.filter((error) => !("key" in error && PRESET_CHANGE_NOTICES.has(error.key))));
    reusedSettings.current = null;
    setRatingReused(false);
    setFallbackWorkflow("txt2img");
    setFallbackInputs({});
    const next = presets.find((preset) => preset.name === name);
    setPresetName(name);
    setImageSize(defaultImageSize(next));
    setSource(null);
    setDenoise(next?.img2img?.denoise.default ?? null);
    if (mode !== "retouch") setRetouchDenoise(next?.inpaint?.denoise.default ?? null);
    // The mask detail settings follow the new preset's bounds. It stays on for a preset that offers it, and
    // a preset without it turns it off, so that it never comes back already on.
    setMaskDetail(null);
    if (next?.mask_detail == null) setMaskDetailOn(false);
    setDetailSteps(next?.detail == null ? null : [defaultDetailValue(next.detail)]);
    setStyleTags(next?.style_tags ?? []);
    setNegativeTags(next?.negative_tags ?? []);
    if (next !== undefined) setSteps(inputText(next.params.steps));
  }

  function selectedGroupTags(kind: PromptEntry["kind"]): string[] {
    return tagGroups
      .filter((group) => group.kind === kind && selectedGroupIds.includes(group.id))
      .flatMap((group) => group.tags);
  }

  function handleUseModelAndSeed(card: CharacterCard) {
    if (card.seed !== null && card.seed !== undefined) {
      setSeed(String(card.seed));
      setSeedMode("fixed");
    }
    if (card.preset && presets.some((p) => p.name === card.preset)) {
      selectPreset(card.preset);
    }
  }

  function handleFormKeyDown(event: ReactKeyboardEvent<HTMLFormElement>) {
    const target = event.target;
    if (
      !(target instanceof HTMLTextAreaElement)
      || (target.id !== "prompt" && target.id !== "negative-prompt")
      || event.key !== "Enter"
      || (!event.ctrlKey && !event.metaKey)
      || event.repeat
      || event.nativeEvent.isComposing
    ) {
      return;
    }

    const submitButton = event.currentTarget.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (submitButton === null || submitButton.disabled) return;
    event.preventDefault();
    event.currentTarget.requestSubmit(submitButton);
  }

  const { submitForm, cancelRepeatSubmit, confirmRepeatSubmit } = useCreateSubmit({
    mode, noModelDeployed, selectedPreset, retouchState, batchCount, seedMode, castAtSubmit, styleTags, negativeTags,
    tagGroups, selectedGroupIds, selectedGroupTags, ratingMap, ratingTags, ratingReused, ratingLevel, sizeError,
    detailBlocked, detailSent, detailSteps, fallbackInputs, fallbackWorkflow, reusedSettings, reusedParams,
    variationOffered, variationActive, variationStrengthValue, strengthBounds, variationSeed, variationSeedMode,
    variationSeedMax, source, denoise, characterLayout, imageSize, mountedRef, submittingRef, submitButtonRef,
    repeatSubmitRef, reuseGroupsPendingRef, reuseCastPendingRef, openCreateDrawerRef, activeJobsRef, receiveJob,
    closeCreateDrawer, setSubmitting, setRepeatSubmit, setErrors, setSeed, setVariationSeed,
    setRestoreGenerateFocusAfterPost, setRegenerateStop,
  });

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // The Regenerate this submit is for, taken by this submit alone.
    const regenerated = regenerateSubmitRef.current;
    regenerateSubmitRef.current = null;
    const restoreGenerateFocus = regenerated === null && document.activeElement === submitButtonRef.current;
    // Generate, or Ctrl+Enter, pressed while a Regenerate is under way adds nothing until it has posted or stopped.
    if (regenerated === null && regeneratingRef.current !== null) return;
    // A Regenerate the submit does not post stops, beside whatever reason the form shows.
    if (!await submitForm(event, regenerated, restoreGenerateFocus) && regenerated !== null) stopRegenerate([]);
  }

  const stepsCount = steps.trim() === "" ? Number.NaN : Number(steps);
  const imagesCount = parseBatchCount(batchCount);
  const seedModeName = t(seedMode === "random" ? "generate.seed.summaryRandom" : "generate.seed.summaryFixed");
  const stepsSummary = Number.isFinite(stepsCount)
    // The count chooses the plural form; the steps are shown as typed, so they gain no group separator.
    ? t("generate.settings.summary", { mode: seedModeName, count: stepsCount, steps: steps.trim() })
    : t("generate.settings.summaryPending", { mode: seedModeName });
  const imagesSummary = imagesCount !== null && imagesCount > 1
    ? t("generate.settings.summaryImages", { summary: stepsSummary, images: imagesCount })
    : stepsSummary;
  const settingsSummary = variationActive
    ? t("generate.settings.summaryVariation", { summary: imagesSummary, strength: String(variationStrengthValue) })
    : imagesSummary;
  return (
    <Stack gap="lg" className="generate-panel">
      <form onSubmit={handleSubmit} onKeyDown={handleFormKeyDown} className="generate-panel__form">
        <div className="generate-panel__fields ws-touch-targets">
          {presetError !== null && (
            <Alert color="red" role="alert">
              {t("generate.presetsUnavailable", { error: presetError.map((error) => formatNotice(t, error)).join(" ") })}{" "}
              <Button type="button" variant="light" onClick={() => setPresetLoadAttempt((attempt) => attempt + 1)}>
                {t("common.retry")}
              </Button>
            </Alert>
          )}

          <ModeModelSection
            mode={mode}
            setMode={setMode}
            modeSwitchNotice={modeSwitchNotice}
            presets={presets}
            presetsLoading={presetsLoading}
            presetName={presetName}
            selectedPreset={selectedPreset}
            noModelDeployed={noModelDeployed}
            selectPreset={selectPreset}
            presetInfoOpen={presetInfoOpen}
            setPresetInfoOpen={setPresetInfoOpen}
            reusedLorasDiffer={reusedLorasDiffer}
            reuseGroupNotice={reuseGroupNotice}
            setReuseGroupNotice={setReuseGroupNotice}
            reuseCastNotice={reuseCastNotice}
            setReuseCastNotice={setReuseCastNotice}
          />

          {/* Retouch starts from its source and mask, so they come first, before what describes the result. */}
          {mode === "retouch" && selectedPreset?.inpaint != null && (
            <Box
              component="section"
              aria-label={t("generate.source.section")}
              data-testid="retouch-source-section"
              className="generate-panel__source generate-panel__section"
            >
              <Text className="generate-panel__heading">{t("generate.source.section")}</Text>
              <RetouchBlock
                inpaint={selectedPreset.inpaint}
                source={retouchSource}
                sourcePreviewUrl={retouchSourceUrl}
                maskPreviewUrl={retouchMaskUrl}
                maskCoverage={retouchMaskCoverage}
                denoise={retouchDenoiseValue}
                onSourceChange={(next) => {
                  setRetouchSource(next);
                  setRetouchMask(null);
                }}
                onOpenEditor={openMaskEditor}
                entryAsk={retouchEntryAsk}
                onEntryDone={() => setRetouchEntryAsk(false)}
                onReveal={() => openCreateDrawerRef.current()}
                onDenoiseChange={setRetouchDenoise}
                onExtend={({ file, mask, coverage }) => {
                  setExtendedRetouchSource({ kind: "upload", file });
                  setRetouchMask({ kind: "upload", blob: mask, coverage });
                  setRetouchDenoise(1.0);
                  // An extension fills its new strip by inpainting it in full.
                  setMaskDetailOn(false);
                }}
                maskDetail={selectedPreset.mask_detail ?? null}
                maskDetailOn={maskDetailOn}
                maskDetailValue={maskDetailValue}
                maskDetailUnavailable={retouchSourceOrigin === "extend" ? "retouch.maskDetail.extended" : null}
                onMaskDetailOnChange={setMaskDetailOn}
                onMaskDetailChange={setMaskDetail}
              />
            </Box>
          )}

          <CharacterSlotsRow
            mode={mode}
            selectedCharacters={selectedCharacters}
            isDraft={isDraft}
            guidanceId={characterGuidanceId}
            characterWeights={characterWeights}
            setCharacterWeights={setCharacterWeights}
            characterExtras={characterExtras}
            setCharacterExtras={setCharacterExtras}
            characterLayout={characterLayout}
            setCharacterLayout={setCharacterLayout}
            sideBySideActive={sideBySideActive}
            sideBySideBlocked={sideBySideBlocked}
            openCharacterDrawer={openCharacterDrawer}
            addDraft={addDraft}
            editDraft={editDraft}
            toggleCharacter={toggleCharacter}
            swapCharacters={swapCharacters}
            removedCardNote={removedCardNote}
          />

          <PromptField value={prompt} onChange={setPrompt} sideBySide={sideBySideActive} />

          <StyleTagsSection
            selectedPreset={selectedPreset}
            selectedGroupCount={selectedGroupCount}
            tagsOpened={tagsDrawer.opened}
            openTagGroups={openTagGroups}
            clearTagGroups={() => { setSelectedGroupIds([]); setCharacterGroupIds({}); }}
            styleTagsOpen={styleTagsOpen}
            setStyleTagsOpen={setStyleTagsOpen}
            styleTags={styleTags}
            setStyleTags={setStyleTags}
          />

          <OutputSection
            mode={mode}
            selectedPreset={selectedPreset}
            imageSize={imageSize}
            setImageSize={setImageSize}
            source={source}
            ratingMap={ratingMap}
            ratingTags={ratingTags}
            ratingLevel={ratingLevel}
            setRatingLevel={setRatingLevel}
            ratingReused={ratingReused}
            setRatingReused={setRatingReused}
            reusedCaption={reusedCaption}
          />

          <NegativeSection
            selectedPreset={selectedPreset}
            negativeOpen={negativeOpen}
            setNegativeOpen={setNegativeOpen}
            negativePrompt={negativePrompt}
            setNegativePrompt={setNegativePrompt}
            negativeTags={negativeTags}
            setNegativeTags={setNegativeTags}
          />

          <SettingsSection
            mode={mode}
            selectedPreset={selectedPreset}
            source={source}
            setSource={setSource}
            imageInputOpen={imageInputOpen}
            setImageInputOpen={setImageInputOpen}
            denoise={denoise}
            setDenoise={setDenoise}
            detailOn={detailOn}
            setDetailOn={setDetailOn}
            detailSteps={detailSteps}
            setDetailSteps={setDetailSteps}
            detailHintId={detailHintId}
            settingsOpen={settingsOpen}
            toggleSettings={() => {
              settingsScrollPending.current = !settingsOpen;
              setSettingsOpen((opened) => !opened);
            }}
            settingsFieldsRef={settingsFieldsRef}
            showSettingsFields={showSettingsFields}
            settingsSummary={settingsSummary}
            seed={seed}
            setSeed={setSeed}
            seedMode={seedMode}
            setSeedMode={setSeedMode}
            batchCount={batchCount}
            setBatchCount={setBatchCount}
            steps={steps}
            onStepsChange={(value) => {
              stepsEdited.current = true;
              setSteps(value);
            }}
            variationOffered={variationOffered}
            variationStrength={variationStrength}
            setVariationStrength={setVariationStrength}
            strengthBounds={strengthBounds}
            variationSeed={variationSeed}
            setVariationSeed={setVariationSeed}
            variationSeedMode={variationSeedMode}
            setVariationSeedMode={setVariationSeedMode}
            variationActive={variationActive}
          />
        </div>

        <div className="generate-panel__footer" data-testid="generate-footer">
          {regenerateStop !== null && (
            <Alert
              color="yellow"
              role="alert"
              withCloseButton
              closeButtonLabel={t("common.close")}
              onClose={() => setRegenerateStop(null)}
              data-testid="regenerate-stopped"
            >
              <Text size="sm">{t("generate.regenerate.stopped")}</Text>
              {regenerateStop.map((line, index) => {
                const text = formatNotice(t, line);
                return <Text size="sm" key={`${index}-${text}`}>{text}</Text>;
              })}
            </Alert>
          )}
          {errors.length > 0 && (
            <Alert color="red" role="alert">
              <List spacing={4} size="sm">
                {errors.map((error, index) => {
                  const text = formatNotice(t, error);
                  return <List.Item key={String(index) + text}>{text}</List.Item>;
                })}
              </List>
            </Alert>
          )}
          {noModelDeployed && (
            <Text size="xs" c="dimmed" data-testid="generate-disabled-reason">{t(NO_MODEL_NOTICE)}</Text>
          )}
          {mode === "create" && sizeError !== null && (
            <Text size="xs" c="red" data-testid="generate-disabled-reason">{formatNotice(t, sizeError)}</Text>
          )}
          {detailBlocked !== null && (
            <Text size="xs" c="red" data-testid="generate-disabled-reason">{formatNotice(t, detailBlocked)}</Text>
          )}
          {(reuseGroupsPending || reuseCastPending) && (
            <Text size="xs" c="dimmed" data-testid="generate-disabled-reason">
              {reuseCastPending ? t("generate.checkingCards") : t("generate.checkingGroups")}
            </Text>
          )}
          {regenerateReading !== null && (
            <Text size="xs" c="dimmed" data-testid="generate-disabled-reason">{t("generate.regenerate.checkingPresets")}</Text>
          )}
          {mode === "retouch" && retouchBlockedReason !== null && !noModelDeployed && (
            <Text size="xs" c="red" data-testid="generate-disabled-reason">{t(retouchBlockedReason)}</Text>
          )}
          <Button
            ref={submitButtonRef}
            type="submit"
            disabled={submitting || reuseGroupsPending || reuseCastPending || regenerateReading !== null || noModelDeployed || (mode === "create" ? sizeError !== null || detailBlocked !== null : retouchBlockedReason !== null)}
            fullWidth
            size="md"
            title={t("generate.submitShortcut")}
          >
            {submitting ? t("generate.submitting") : t("generate.generate")}
          </Button>
        </div>
      </form>

      <CharacterDrawerSurface
        drawer={characterDrawer}
        cast={cast}
        onUseModelAndSeed={handleUseModelAndSeed}
        currentPrompt={prompt}
        currentSeed={seed}
        currentPreset={presetName}
        presets={presets}
      />

      <MaskEditorSurface
        loaded={maskEditorLoaded}
        setLoaded={setMaskEditorLoaded}
        opened={maskEditorOpen}
        setOpened={setMaskEditorOpen}
        sourceUrl={retouchSourceUrl}
        maskUrl={retouchMaskUrl}
        setMask={setRetouchMask}
      />

      <TagsDrawer
        drawer={tagsDrawer}
        selectedCharacters={selectedCharacters}
        tagCard={tagCard}
        tagTarget={tagTarget}
        setTagTarget={setTagTarget}
        tagTargetCounts={tagTargetCounts}
        groupViewIds={groupViewIds}
        setGroupViewIds={setGroupViewIds}
        tagGroups={tagGroups}
        setTagGroups={setTagGroups}
        tagGroupsLoaded={tagGroupsLoaded}
        loadCurrentTagGroups={loadCurrentTagGroups}
        tagPackWarning={tagPackWarning}
      />

      {/* Without the layout's top bar, as the standalone panel, the queue shows inline; with it, the
          badge's popover shows the queue and the gallery column holds none. */}
      {reportQueue === null && <InlineQueue queue={queueReport} headingRef={queueHeadingRef} />}

      <QueueCancelDialogs
        cancelId={cancelId} setCancelId={setCancelId} cancelling={cancelling} cancelGeneration={cancelGeneration}
        batchCancelIds={batchCancelIds} batchRunning={batchRunning} closeBatchCancel={closeBatchCancel}
        cancelBatch={cancelBatch}
      />
      <RepeatSubmitDialog opened={repeatSubmit !== null} onCancel={cancelRepeatSubmit} onConfirm={confirmRepeatSubmit} />
    </Stack>
  );
}
