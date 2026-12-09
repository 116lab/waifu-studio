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
  Drawer,
  List,
  Loader,
  SegmentedControl,
  Stack,
  Text,
} from "@mantine/core";
import {
  ApiError,
  createJob,
  getPresets,
  listJobs,
  type CharacterCard,
  type CreateJobRequest,
  type Job,
  type Preset,
  type MaskRequest,
} from "../api/client";
import { randomSeed } from "../seed";
import { LazySurface, OpenAfterMount } from "./LazySurface";
import {
  LazyCharacterDrawer,
  LazyMaskEditor,
  LazyTagGroupSelector,
  preloadCharacterDrawer,
  preloadRetouchSurfaces,
  preloadTagGroupSelector,
} from "./lazySurfaces";
import {
  CHARACTER_SLOT_COUNT,
  CHARACTER_SLOT_LABELS,
  normalizeCharacterWeight,
  slotSnapshot,
} from "./character/slots";
import { loadPromptEntries } from "./tags/loadPromptEntries";
import { restorePromptEntryIds, type LoadedPromptEntries, type PromptEntry } from "./tags/promptPackEntries";
import {
  countSelected,
  slotIds,
  splitIds,
  viewIds,
  type SelectionLists,
} from "./tags/targetSelection";
import { CharacterSlotsRow } from "./generate/CharacterSlotsRow";
import { ModeModelSection } from "./generate/ModeModelSection";
import { PromptField } from "./generate/PromptField";
import type { SeedMode } from "./generate/SeedField";
import { OutputSection, SettingsSection } from "./generate/SettingsSection";
import { NegativeSection, StyleTagsSection } from "./generate/StyleNegativeSection";
import { parseVariationStrength } from "./generate/VariationFields";
import { BATCH_COUNT_MAX, parseBatchCount } from "./generate/BatchCountField";
import {
  imageSizeError,
} from "./generate/imageSize";
import {
  type ImageSourceReference,
  type SourceImageValue,
} from "./generate/SourceImageField";
import { formatNotice, hasMessage, useI18n, type MessageKey, type Notice } from "../i18n";
import { GenerationQueueReportContext } from "./queue/GenerationQueueContext";
import { errorMessages } from "./requestError";
import {
  CreateDrawerContext,
  OpenCreateDrawerContext,
  RestoreCreateSubmitFocusContext,
} from "./CreateDrawerContext";
import { RetouchBlock } from "./retouch/RetouchBlock";
import { buildRetouchRequest, readBlobBase64, restoredMaskDetailValue } from "./retouch/request";
import { useRetouchState } from "./retouch/useRetouchState";
import type { FiledImage } from "./jobs/FiledImage";
import { useLogReader, type JobLog } from "./jobs/jobLog";
import {
  defaultDetailValue, detailBlockedReason, generateDetail, restoredDetailSteps, type DetailValue,
} from "./detail/DetailFields";
import {
  newestJob, presetLorasFor, REPEAT_CHECK_LIMIT, repeatsJob, sameImageSettings, sameLoras, sendsJob, sendsUpload,
  type PresetLoras,
} from "./generate/repeatJob";
import {
  BatchStopped,
  consecutiveSeeds,
  failureNotices,
  isVariationJob,
  observeGenerateSubmitFocus,
  tagsOrNone,
  withoutVariation,
  type PendingRegenerate,
  type PreparedSubmit,
  type RegenerateSubmit,
} from "./generate/submitHelpers";
import { readContentLevel } from "./generate/contentLevel";
import { addToExtra, addToPlainList, fallbackNotice, PACK_ENTRY_ID_PREFIX } from "./generate/tagFallback";
import { useLatestState } from "./generate/useLatestState";
import { useCharacterCast } from "./generate/useCharacterCast";
import { useActiveJobs } from "./queue/useActiveJobs";
import { useQueueCancel } from "./queue/useQueueCancel";
import { InlineQueue, QueueCancelDialogs } from "./queue/QueueCancelDialogs";
import { RepeatSubmitDialog } from "./generate/RepeatSubmitDialog";
import { inputText } from "./jobs/inputText";
import {
  defaultImageSize,
  draftFromSnapshot,
  recordedName,
  recordedSlotNote,
  REUSED_PARAM_LABELS,
  reusedImageSize,
  sameLoraSettings,
  type ImageSizeValue,
} from "./generate/reuseHelpers";
import { composeRegionParts, composeTags } from "./generate/composePrompt";
import {
  fallbackRequestInputs,
  readFileBase64,
  reusableSource,
  sourceForPreset,
} from "./generate/sourceHelpers";

export { fallbackRequestInputs, sourceForPreset } from "./generate/sourceHelpers";

const DEFAULT_PROMPT = "1girl, {characters}";
const SOURCE_PRESET_NOTICE: MessageKey = "generate.notice.sourcePreset";
const NO_MODEL_NOTICE: MessageKey = "generate.noModel.reason";
const DISABLED_IMG2IMG_PRESET_NOTICE: MessageKey = "generate.notice.disabledImg2img";
const DISABLED_LORA_PRESET_NOTICE: MessageKey = "generate.notice.disabledLora";
const NO_RETOUCH_NOTICE: MessageKey = "generate.notice.noRetouch";
const RETOUCH_LOADING_NOTICE: MessageKey = "generate.notice.retouchLoading";
const DISABLED_RETOUCH_PRESET_NOTICE: MessageKey = "generate.notice.disabledRetouch";
const INVALID_SEED_NOTICE: Notice = { key: "generate.seed.invalid", params: { max: String(Number.MAX_SAFE_INTEGER) } };
/** The strength a Generate variations press sets when the job had none. */
const VARIATIONS_STRENGTH = "0.25";
/** The images a Generate variations press asks for. */
const VARIATIONS_IMAGES = "4";
const INVALID_COUNT_NOTICE: Notice = { key: "generate.images.invalid", params: { max: BATCH_COUNT_MAX } };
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
  const [characterDrawerOpen, setCharacterDrawerOpen] = useState(false);
  const [characterDrawerLoaded, setCharacterDrawerLoaded] = useState(false);
  const characterDrawerOpener = useRef<HTMLElement | null>(null);
  const [negativeOpen, setNegativeOpen] = useState(false);
  const [styleTagsOpen, setStyleTagsOpen] = useState(false);
  const [imageInputOpen, setImageInputOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [tagsOpened, setTagsOpened] = useState(false);
  const [tagSelectorLoaded, setTagSelectorLoaded] = useState(reuse !== null);
  const tagGroupsOpener = useRef<HTMLElement | null>(null);
  const [maskEditorLoaded, setMaskEditorLoaded] = useState(false);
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
    if (reuse !== null) setTagSelectorLoaded(true);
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
    restoreSource: restoreRetouchSource,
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
    isRetouchJob,
    maskRecord,
  } = retouchState;
  useEffect(() => {
    if (maskEditorOpen) setMaskEditorLoaded(true);
  }, [maskEditorOpen]);
  useEffect(() => {
    if (mode === "retouch") preloadRetouchSurfaces();
  }, [mode]);

  function openCharacterDrawer(opener: HTMLElement) {
    characterDrawerOpener.current = opener;
    preloadCharacterDrawer();
    setCharacterDrawerLoaded(true);
    setCharacterDrawerOpen(true);
  }

  function openTagGroups(opener: HTMLElement) {
    tagGroupsOpener.current = opener;
    preloadTagGroupSelector();
    setTagSelectorLoaded(true);
    setTagsOpened(true);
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

  const {
    characters, setCharacters, charactersLoaded, charactersRef, selectedCharacterIds, setSelectedCharacterIds,
    selectedCharacterIdsRef, drafts, setDrafts, draftToEdit, setDraftToEdit, freshDraftId, characterWeights,
    setCharacterWeights, characterExtras, setCharacterExtras, characterExtrasRef, characterGroupIds, setCharacterGroupIds,
    loadCurrentCharacters, handleCharactersChange, toggleCharacter, swapCharacters, clearCharacterSelection, addDraft,
    editDraft, cancelDraftEdit, changeDraft, replaceDraftWithCard, castAtSubmit,
  } = useCharacterCast({ tagGroups, setCharacterDrawerLoaded, setRemovedCardNote });

  useEffect(() => {
    void loadCurrentCharacters().catch(() => {});
  }, []);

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
    setMaskEditorLoaded(true);
    setMaskEditorOpen(true);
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
          const reusedPreset = loaded.find((preset) => preset.name === reused.preset);
          setPresetName(reusedPreset?.name ?? null);
          setImageSize(reusedImageSize(reused, reusedPreset));
          restoreRatingSettings(reused, loaded);
          setSource(reusableSource(reused, loaded));
          const restoreRetouch = isRetouchJob(reused);
          setMode(restoreRetouch ? "retouch" : "create");
          restoreRetouchSource(restoreRetouch ? reused : null, loaded);
          const storedMask = maskRecord(reused);
          setRetouchMask(restoreRetouch && storedMask !== null
            ? { kind: "earlier", job_id: reused.id, coverage: storedMask.coverage }
            : null);
          setRetouchDenoise(restoreRetouch
            ? reusedPreset?.inpaint?.workflow === reused.workflow && typeof reused.inputs["denoise"] === "number"
              ? reused.inputs["denoise"]
              : reusedPreset?.inpaint?.denoise.default ?? null
            : null);
          restoreMaskDetail(restoreRetouch ? reused : null, reusedPreset);
          restoreDetail(reused, reusedPreset);
          if (reusedPreset?.img2img != null) {
            setDenoise(reusedPreset.img2img.workflow === reused.workflow
              && typeof reused.inputs["denoise"] === "number"
              ? reused.inputs["denoise"]
              : reusedPreset.img2img.denoise.default);
          } else {
            setDenoise(null);
          }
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

  /** Puts back the mask detail a reused retouch job ran, or the preset's own settings with it off. */
  function restoreMaskDetail(settingsJob: Job | null, reusedPreset: Preset | undefined) {
    const options = reusedPreset?.mask_detail ?? null;
    const restored = settingsJob === null || options === null ? null : restoredMaskDetailValue(settingsJob, options);
    setMaskDetailOn(restored !== null);
    setMaskDetail(restored);
  }

  /** Puts back the detail a reused job's generation ran, or the preset's own settings with Detail off. */
  function restoreDetail(settingsJob: Job, reusedPreset: Preset | undefined) {
    const detail = reusedPreset?.detail ?? null;
    const restored = detail === null || settingsJob.workflow !== reusedPreset?.workflow
      ? null : restoredDetailSteps(settingsJob, detail);
    setDetailOn(restored !== null);
    setDetailSteps(restored ?? (detail === null ? null : [defaultDetailValue(detail)]));
  }

  function selectedGroupTags(kind: PromptEntry["kind"]): string[] {
    return tagGroups
      .filter((group) => group.kind === kind && selectedGroupIds.includes(group.id))
      .flatMap((group) => group.tags);
  }

  function restoreRatingSettings(settingsJob: Job, availablePresets: Preset[]) {
    const recorded = settingsJob.settings;
    if (recorded === null || recorded === undefined) {
      setRatingLevel("safe");
      setRatingReused(true);
      return;
    }

    setRatingLevel(recorded.rating ?? "safe");
    const reusedPreset = availablePresets.find((preset) => preset.name === settingsJob.preset);
    setRatingReused(recorded.rating === null && Object.keys(reusedPreset?.rating ?? {}).length > 0);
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

  function applyReuseSettings(settingsJob: Job) {
    const applyVersion = ++reuseApplyVersion.current;
    setRegenerateStop(null);
    // A restore ends a Regenerate under way, which then sends nothing.
    regeneratingRef.current = null;
    setRegenerateReading(null);
    setReuseGroupsPending(false);
    setReuseCastPending(false);
    reusedSettings.current = settingsJob;
    setPresetName(presets.find((preset) => preset.name === settingsJob.preset)?.name ?? null);
    const reusedPreset = presets.find((preset) => preset.name === settingsJob.preset);
    setImageSize(reusedImageSize(settingsJob, reusedPreset));
    setDenoise(reusedPreset?.img2img?.workflow === settingsJob.workflow
      && typeof settingsJob.inputs["denoise"] === "number"
      ? settingsJob.inputs["denoise"]
      : reusedPreset?.img2img?.denoise.default ?? null);
    setSource(reusableSource(settingsJob, presets));
    restoreDetail(settingsJob, reusedPreset);
    const restoreRetouch = isRetouchJob(settingsJob);
    setMode(restoreRetouch ? "retouch" : "create");
    restoreRetouchSource(restoreRetouch ? settingsJob : null, presets);
    const storedMask = maskRecord(settingsJob);
    setRetouchMask(restoreRetouch && storedMask !== null
      ? { kind: "earlier", job_id: settingsJob.id, coverage: storedMask.coverage }
      : null);
    setRetouchDenoise(restoreRetouch
      ? reusedPreset?.inpaint?.workflow === settingsJob.workflow && typeof settingsJob.inputs["denoise"] === "number"
        ? settingsJob.inputs["denoise"]
        : reusedPreset?.inpaint?.denoise.default ?? null
      : null);
    restoreMaskDetail(restoreRetouch ? settingsJob : null, reusedPreset);
    setFallbackWorkflow(settingsJob.workflow);
    setFallbackInputs(settingsJob.inputs);
    setReuseGroupNotice(null);
    setReuseCastNotice(null);
    restoreRatingSettings(settingsJob, presets);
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

  async function submitRetouch(event: FormEvent<HTMLFormElement>, restoreGenerateFocus: boolean) {
    if (noModelDeployed) {
      setErrors([{ key: NO_MODEL_NOTICE }]);
      return;
    }
    const inpaint = selectedPreset?.inpaint;
    if (selectedPreset === undefined || inpaint == null) {
      setErrors([{ key: NO_RETOUCH_NOTICE }]);
      return;
    }
    if (retouchSource === null || retouchMask === null) return;
    const images = parseBatchCount(batchCount);
    if (images === null) {
      setErrors([INVALID_COUNT_NOTICE]);
      return;
    }
    const formData = new FormData(event.currentTarget);
    let rawSeed = String(formData.get("seed") ?? "");
    const drawn = seedMode === "random" ? Array.from({ length: images }, () => randomSeed()) : [];
    if (seedMode === "random") {
      rawSeed = String(drawn[0]);
      flushSync(() => setSeed(rawSeed));
    }
    if (!/^[0-9]+$/.test(rawSeed)) {
      setErrors([INVALID_SEED_NOTICE]);
      return;
    }
    const numericSeed = Number(rawSeed);
    if (!Number.isSafeInteger(numericSeed) || numericSeed < 0) {
      setErrors([INVALID_SEED_NOTICE]);
      return;
    }
    const seeds = seedMode === "random" ? drawn : consecutiveSeeds(numericSeed, images);
    if (seeds === null) {
      setErrors([{ key: "generate.images.seedOverflow", params: { seed: rawSeed, images, max: String(Number.MAX_SAFE_INTEGER) } }]);
      return;
    }
    const denoise = retouchState.denoise ?? inpaint.denoise.default;
    const { slotsAtSubmit, targetAlbumIds } = castAtSubmit();
    const promptText = String(formData.get("prompt") ?? "");
    const negativePromptText = String(formData.get("negative_prompt") ?? "");
    const request = buildRetouchRequest({
      preset: selectedPreset,
      prompt: promptText,
      negativePrompt: negativePromptText,
      composedPrompt: composeTags(
        slotsAtSubmit,
        promptText,
        styleTags,
        selectedGroupTags("style"),
        ratingTags?.style ?? [],
      ),
      composedNegativePrompt: composeTags(
        [],
        negativePromptText,
        negativeTags,
        selectedGroupTags("negative"),
        ratingTags?.negative ?? [],
      ),
      styleTags,
      negativeTags,
      tagGroups,
      selectedGroupIds,
      ratingReused,
      ratingLevel,
      characters: slotsAtSubmit,
      seed: numericSeed,
      steps: Number(formData.get("steps")),
      denoise,
      sourceOrigin: retouchSourceOrigin,
      maskDetail: maskDetailOn && selectedPreset.mask_detail != null && retouchSourceOrigin === null ? maskDetailValue : null,
    });
    setErrors([]);
    await submitLocked(seedMode === "fixed", async () => {
      if (retouchSource.kind === "upload") {
        request.source = { kind: "upload", data: await readFileBase64(retouchSource.file) };
      } else {
        request.source = retouchSource;
      }
      const mask: MaskRequest = retouchMask.kind === "upload"
        ? { kind: "upload", data: await readBlobBase64(retouchMask.blob) }
        : { kind: "earlier", job_id: retouchMask.job_id };
      request.mask = mask;
      return request;
    }, { seeds, showSeeds: seedMode === "random" }, targetAlbumIds, (error) => retouchMask.kind === "earlier" && error instanceof ApiError
      && error.status === 422 && error.errors.includes("mask not found")
      ? [{ key: "generate.mask.missing" }]
      : retouchSource.kind !== "upload" && error instanceof ApiError
          && error.status === 422 && error.errors.includes("source image not found")
        ? [{ key: "generate.source.missing" }]
        : errorMessages(error), restoreGenerateFocus);
  }

  /**
   * Prepares and posts a batch of jobs under the submit lock. With a fixed seed, a request that would repeat the
   * newest job waits for the user's answer in a confirmation instead of being posted; the first job's request
   * stands for the batch.
   */
  async function submitLocked(
    fixedSeed: boolean,
    prepare: () => Promise<CreateJobRequest>,
    batch: Pick<PreparedSubmit, "seeds" | "showSeeds" | "variationSeeds" | "showVariationSeeds">,
    targetAlbumIds: string[],
    failure: (error: unknown) => Notice[],
    restoreGenerateFocus: boolean,
    closeOnSuccess = true,
  ) {
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const prepared: PreparedSubmit = { request: await prepare(), targetAlbumIds, failure, closeOnSuccess, restoreGenerateFocus, ...batch };
      if (fixedSeed && await repeatsNewestJob(prepared.request)) {
        if (mountedRef.current) setRepeatSubmit(prepared);
        return;
      }
      await postBatch(prepared);
    } catch (error) {
      if (mountedRef.current) setErrors(failureNotices(failure, error));
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  }

  /** Whether the request would generate the same image as the newest job known; a failed read skips the check. */
  async function repeatsNewestJob(request: CreateJobRequest): Promise<boolean> {
    if (sendsUpload(request)) return false;
    // Taken before the read, so a job that settles while it is in flight is in one of the two.
    const active = [...activeJobsRef.current.values()];
    // The api reads its preset catalog when it starts, so the presets are read again rather than taken from
    // the form, which may have loaded them before an edit and a restart.
    let listed: Job[];
    let currentPresets: Preset[];
    try {
      [listed, currentPresets] = await Promise.all([listJobs({ limit: REPEAT_CHECK_LIMIT }), getPresets()]);
    } catch {
      return false;
    }
    // The list is the later record of a job in both.
    const known = [...new Map([...active, ...listed].map((candidate) => [candidate.id, candidate])).values()];
    const newest = newestJob(known);
    return newest !== null && repeatsJob(request, newest, known, presetLorasFor(request.preset, currentPresets));
  }

  /**
   * Posts one job for each seed, in order and one after the other, each under a key of its own with the request
   * the first was given, the seed aside. The first failure stops the rest; a batch that had queued some jobs
   * throws a `BatchStopped` saying how many. The drawer closes and focus returns once the last has posted.
   */
  async function postBatch({ request, targetAlbumIds, closeOnSuccess, restoreGenerateFocus, seeds, showSeeds, variationSeeds = null, showVariationSeeds = false }: PreparedSubmit) {
    const focusMovement = restoreGenerateFocus ? observeGenerateSubmitFocus(submitButtonRef.current) : null;
    let queued = 0;
    try {
      for (const [index, seed] of seeds.entries()) {
        if (queued > 0 && showSeeds && mountedRef.current) flushSync(() => setSeed(String(seed)));
        const variation = variationSeeds === null ? null : variationSeeds[index]!;
        if (queued > 0 && variation !== null && showVariationSeeds && mountedRef.current) flushSync(() => setVariationSeed(String(variation)));
        const created = await createJob({
          ...request,
          inputs: { ...request.inputs, seed, ...(variation === null ? {} : { variation_seed: variation }) },
          // The api files the job's images to these albums when it succeeds, with or without this page.
          ...(targetAlbumIds.length > 0 ? { album_ids: targetAlbumIds } : {}),
        }, crypto.randomUUID());
        queued += 1;
        if (mountedRef.current) receiveJob(created);
      }
    } catch (error) {
      focusMovement?.stop();
      throw queued === 0 ? error : new BatchStopped(error, queued, seeds.length);
    }
    focusMovement?.stop();
    if (mountedRef.current) {
      if (closeOnSuccess) closeCreateDrawer();
      if (restoreGenerateFocus) setRestoreGenerateFocusAfterPost(focusMovement?.moved() ?? false);
    }
  }

  /** Cancel or Escape: posts nothing and hands focus back to Generate, which the lock had disabled. */
  function cancelRepeatSubmit() {
    flushSync(() => setRepeatSubmit(null));
    submitButtonRef.current?.focus();
  }

  /** Generate anyway: posts the batch the confirmation held, once. */
  async function confirmRepeatSubmit() {
    const prepared = repeatSubmitRef.current;
    if (prepared === null || submittingRef.current) return;
    setRepeatSubmit(null);
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await postBatch(prepared);
    } catch (error) {
      if (mountedRef.current) setErrors(failureNotices(prepared.failure, error));
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  }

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

  /** Generate's submit, and Regenerate's; returns whether the request was handed on to be posted. */
  async function submitForm(
    event: FormEvent<HTMLFormElement>,
    regenerated: RegenerateSubmit | null,
    restoreGenerateFocus: boolean,
  ): Promise<boolean> {
    if (submittingRef.current || repeatSubmitRef.current !== null
      || reuseGroupsPendingRef.current || reuseCastPendingRef.current) return false;
    setRegenerateStop(null);
    if (mode === "retouch") {
      if (regenerated !== null) return false;
      await submitRetouch(event, restoreGenerateFocus);
      return true;
    }
    if (noModelDeployed) {
      setErrors([{ key: NO_MODEL_NOTICE }]);
      return false;
    }
    if (sizeError !== null || detailBlocked !== null) return false;
    const imageToImagePresetDisabled = selectedPreset === undefined
      && Object.hasOwn(fallbackInputs, "source_image");
    const recordedLoras = reusedSettings.current?.inputs["loras"];
    const loraPresetDisabled = selectedPreset === undefined
      && Array.isArray(recordedLoras)
      && recordedLoras.length > 0;
    if (imageToImagePresetDisabled || loraPresetDisabled) {
      setErrors([{
        key: imageToImagePresetDisabled ? DISABLED_IMG2IMG_PRESET_NOTICE : DISABLED_LORA_PRESET_NOTICE,
      }]);
      return false;
    }
    // A Regenerate is one job whatever the count in the form.
    const images = regenerated === null ? parseBatchCount(batchCount) : 1;
    if (images === null) {
      setErrors([INVALID_COUNT_NOTICE]);
      return false;
    }
    const formData = new FormData(event.currentTarget);
    // A variation is sent only with a strength above 0; with none the request is the one a preset without variation
    // sends, and the api takes the workflow's defaults, which are no variation.
    if (variationOffered && variationStrengthValue === null) {
      setErrors([{ key: "generate.variation.strength.invalid", params: { min: String(strengthBounds.min), max: String(strengthBounds.max) } }]);
      return false;
    }
    let numericVariationSeed = 0;
    if (variationActive && variationSeedMode === "fixed") {
      numericVariationSeed = /^[0-9]+$/.test(variationSeed) ? Number(variationSeed) : Number.NaN;
      if (!Number.isSafeInteger(numericVariationSeed) || numericVariationSeed > variationSeedMax) {
        setErrors([{ key: "generate.variation.seed.invalid", params: { max: String(variationSeedMax) } }]);
        return false;
      }
    }
    const variationSeeds = !variationActive ? null
      : variationSeedMode === "fixed" ? consecutiveSeeds(numericVariationSeed, images, variationSeedMax) : [];
    if (variationActive && variationSeeds === null) {
      setErrors([{ key: "generate.variation.seed.overflow", params: { seed: variationSeed, images, max: String(variationSeedMax) } }]);
      return false;
    }
    let rawSeed = String(formData.get("seed") ?? "");
    // With a variation every job keeps the first job's seed and varies its variation seed, so only one seed is drawn.
    const drawn = seedMode === "random" ? Array.from({ length: variationActive ? 1 : images }, () => randomSeed()) : [];
    if (seedMode === "random") {
      rawSeed = String(drawn[0]);
      flushSync(() => setSeed(rawSeed));
    }

    if (!/^[0-9]+$/.test(rawSeed)) {
      setErrors([INVALID_SEED_NOTICE]);
      return false;
    }

    const numericSeed = Number(rawSeed);
    if (!Number.isSafeInteger(numericSeed) || numericSeed < 0) {
      setErrors([INVALID_SEED_NOTICE]);
      return false;
    }
    const seeds = variationActive ? Array.from({ length: images }, () => numericSeed)
      : seedMode === "random" ? drawn : consecutiveSeeds(numericSeed, images);
    if (seeds === null) {
      setErrors([{ key: "generate.images.seedOverflow", params: { seed: rawSeed, images, max: String(Number.MAX_SAFE_INTEGER) } }]);
      return false;
    }
    if (variationSeeds !== null && variationSeedMode === "random") {
      // Drawn after the checks that can stop the submit, so a refused one changes nothing in the form.
      for (let index = 0; index < images; index++) variationSeeds.push(randomSeed());
      flushSync(() => setVariationSeed(String(variationSeeds[0])));
    }

    const selectedImg2Img = selectedPreset?.img2img ?? null;
    const submittedSource = sourceForPreset(source, selectedPreset);
    const submittedDenoise = submittedSource === null
      ? null
      : denoise ?? selectedImg2Img!.denoise.default;
    const requestWorkflow = submittedSource !== null
      ? selectedImg2Img!.workflow
      : selectedPreset?.workflow ?? fallbackWorkflow;
    const fallbackParams = fallbackRequestInputs(fallbackInputs);
    const requestParams = submittedSource !== null
      ? selectedPreset?.img2img?.params ?? {}
      : selectedPreset?.params ?? fallbackParams;
    const requestReusedParams = submittedSource === null
      ? reusedParams
      : selectedPreset?.img2img?.workflow === fallbackWorkflow
        ? Object.fromEntries(Object.keys(selectedPreset.img2img.params)
          .filter((key) => Object.hasOwn(fallbackInputs, key))
          .map((key) => [key, fallbackInputs[key]]))
        : {};
    // The Variation fields set the two variation inputs, so a preset's own value or a reused job's never reaches them.
    const requestParamsWithoutSize = withoutVariation(selectedPreset?.size === null
      ? Object.fromEntries(Object.entries(requestParams).filter(([key]) => key !== "width" && key !== "height"))
      : requestParams);
    const reusedParamsWithoutSize = withoutVariation(selectedPreset?.size === null
      ? Object.fromEntries(Object.entries(requestReusedParams).filter(([key]) => key !== "width" && key !== "height"))
      : requestReusedParams);
    const { slotsAtSubmit, targetAlbumIds } = castAtSubmit();
    const regionParts = characterLayout === "side_by_side"
      && slotsAtSubmit.length === CHARACTER_SLOT_COUNT
      && submittedSource === null
      ? composeRegionParts(slotsAtSubmit)
      : null;
    const request: CreateJobRequest = {
      workflow: requestWorkflow,
      ...(selectedPreset === undefined ? {} : { preset: selectedPreset.name }),
      settings: {
        version: 2,
        prompt: String(formData.get("prompt") ?? ""),
        negative_prompt: String(formData.get("negative_prompt") ?? ""),
        style_tags: styleTags,
        negative_tags: negativeTags,
        tag_groups: tagGroups
          .filter((group) => selectedGroupIds.includes(group.id))
          .map(({ id, name, kind, tags: groupTags }) => ({
            id,
            name,
            kind,
            tags: [...groupTags],
          })),
        rating: ratingReused || Object.keys(ratingMap).length === 0
          ? null
          : ratingLevel as "safe" | "sensitive" | "unrestricted",
        characters: slotsAtSubmit.map(slotSnapshot),
        ...(regionParts === null ? {} : { layout: "side_by_side" as const }),
      },
      ...(regionParts === null ? {} : { regions: { layout: "side_by_side" as const, parts: regionParts } }),
      ...(detailSent && submittedSource === null ? { detail: generateDetail(detailSteps) } : {}),
      inputs: {
        ...requestParamsWithoutSize,
        ...reusedParamsWithoutSize,
        ...(source === null && submittedSource === null && selectedPreset?.size != null
          ? { width: Number(imageSize.width), height: Number(imageSize.height) }
          : {}),
        prompt: composeTags(
          regionParts === null ? slotsAtSubmit : [],
          String(formData.get("prompt") ?? ""),
          styleTags,
          selectedGroupTags("style"),
          ratingTags?.style ?? [],
        ),
        negative_prompt: composeTags(
          [],
          String(formData.get("negative_prompt") ?? ""),
          negativeTags,
          selectedGroupTags("negative"),
          ratingTags?.negative ?? [],
        ),
        seed: numericSeed,
        steps: Number(formData.get("steps")),
        ...(submittedDenoise === null ? {} : { denoise: submittedDenoise }),
        ...(variationActive && submittedSource === null && variationSeeds !== null
          ? { variation_strength: variationStrengthValue!, variation_seed: variationSeeds[0]! }
          : {}),
      },
    };

    // Regenerate sends only what its job sent, the seed aside, with the settings that make the image as recorded;
    // anything else stays in the form to check.
    const variedJob = regenerated !== null && isVariationJob(regenerated.job);
    if (regenerated !== null && (submittedSource?.kind === "upload"
      // A job made with a variation keeps its seed and strength and varies its variation seed, and a form that
      // could not send that stops the Regenerate.
      || (variedJob && (request.inputs?.["variation_strength"] !== regenerated.job.inputs["variation_strength"]
        || request.inputs?.["seed"] !== regenerated.job.inputs["seed"]))
      || !sameImageSettings(request.settings, regenerated.job.settings)
      || !sendsJob(
        {
          ...request,
          inputs: {
            ...request.inputs,
            seed: regenerated.job.inputs["seed"],
            ...(variedJob ? { variation_seed: regenerated.job.inputs["variation_seed"] } : {}),
          },
          ...(submittedSource === null ? {} : { source: submittedSource }),
        },
        regenerated.job,
        [regenerated.job],
        regenerated.presetLoras,
      ))) {
      return false;
    }

    setErrors([]);
    await submitLocked(seedMode === "fixed" && (!variationActive || variationSeedMode === "fixed"), async () => {
      if (submittedSource?.kind === "upload") {
        request.source = { kind: "upload", data: await readFileBase64(submittedSource.file) };
      } else if (submittedSource !== null) {
        request.source = submittedSource;
      }
      return request;
    }, {
      seeds,
      showSeeds: seedMode === "random" && !variationActive,
      variationSeeds: variationActive ? variationSeeds : null,
      showVariationSeeds: variationSeedMode === "random",
    }, targetAlbumIds, (error) => {
      // A Regenerate that was handed on and failed to post has its error in the form, like one that stopped, and the
      // viewer, who pressed it from the gallery, sees nothing of a closed panel: from 64em the panel opens.
      if (regenerated !== null) openCreateDrawerRef.current();
      return submittedSource !== null && submittedSource.kind !== "upload"
        && error instanceof ApiError && error.status === 422
        && error.errors.includes("source image not found")
        ? [{ key: "generate.source.missing" }]
        : errorMessages(error);
    }, restoreGenerateFocus, regenerated?.closeOnSuccess ?? true);
    return true;
  }

  /** The name a slot shows; an unsaved character without a name reads “Unsaved character” in the active language. */
  const slotName = (card: CharacterCard) => card.name.trim() === "" ? t("character.unsaved") : card.name;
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
        <div className="generate-panel__fields generate-panel__touch-targets">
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
            tagsOpened={tagsOpened}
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
          >
            {submitting ? t("generate.submitting") : t("generate.generate")}
          </Button>
        </div>
      </form>

      {characterDrawerLoaded && <LazySurface onFailure={() => { setCharacterDrawerOpen(false); setCharacterDrawerLoaded(false); }}>
        <OpenAfterMount opened={characterDrawerOpen} opener={characterDrawerOpener.current}>{opened => (
          <LazyCharacterDrawer
            opened={opened}
            onClose={() => setCharacterDrawerOpen(false)}
            onUseModelAndSeed={handleUseModelAndSeed}
            onToggleCharacter={toggleCharacter}
            onClearSelection={clearCharacterSelection}
            selectedCharacterIds={selectedCharacterIds}
            initialCharacters={charactersLoaded ? characters : undefined}
            loadCharacters={loadCurrentCharacters}
            onCharactersChange={handleCharactersChange}
            onCharacterUpdated={(updated) => {
              handleCharactersChange(charactersRef.current.map((card) =>
                card.id === updated.id ? updated : card,
              ));
            }}
            onCharacterDeleted={(deletedId) => {
              setSelectedCharacterIds((selected) => selected.filter((id) => id !== deletedId));
            }}
            currentPrompt={prompt}
            currentSeed={seed}
            currentPreset={presetName}
            presets={presets}
            onAddDraft={addDraft}
            draftToEdit={draftToEdit}
            onDraftEditorClose={() => { freshDraftId.current = null; setDraftToEdit(null); }}
            onDraftEditorCancel={cancelDraftEdit}
            onDraftChange={changeDraft}
            onDraftSaved={replaceDraftWithCard}
            onCharacterAdded={(card) => {
              // The list never loaded, so it stays unloaded and the next use fetches the whole list.
              charactersRef.current = [card, ...charactersRef.current];
              setCharacters(charactersRef.current);
            }}
          />
        )}</OpenAfterMount>
      </LazySurface>}

      {maskEditorLoaded && <LazySurface onFailure={() => { setMaskEditorOpen(false); setMaskEditorLoaded(false); }}>
        <OpenAfterMount opened={maskEditorOpen}>{opened => (
          <LazyMaskEditor
            opened={opened}
            sourceUrl={retouchSourceUrl ?? ""}
            initialMaskUrl={retouchMaskUrl}
            onDone={(blob, coverage) => {
              setRetouchMask({ kind: "upload", blob, coverage });
              setMaskEditorOpen(false);
            }}
            onCancel={() => {
              setMaskEditorOpen(false);
            }}
          />
        )}</OpenAfterMount>
      </LazySurface>}

      <Drawer
        opened={tagsOpened}
        onClose={() => setTagsOpened(false)}
        title={t("tagGroups.title")}
        position="right"
        size="xl"
        closeButtonProps={{ "aria-label": t("common.close") }}
        transitionProps={{ duration: 0 }}
        classNames={{ root: "generate-panel__touch-targets" }}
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
        {tagSelectorLoaded && <LazySurface opener={tagGroupsOpener.current} onFailure={() => { setTagsOpened(false); setTagSelectorLoaded(false); }} pending={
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
