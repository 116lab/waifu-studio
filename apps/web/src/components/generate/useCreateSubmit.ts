import type { ContextType, Dispatch, FormEvent, MutableRefObject, SetStateAction } from "react";
import { flushSync } from "react-dom";
import {
  ApiError,
  createJob,
  getPresets,
  listJobs,
  type CreateJobRequest,
  type Job,
  type MaskRequest,
  type Preset,
} from "../../api/client";
import { randomSeed } from "../../seed";
import type { Notice } from "../../i18n";
import { CHARACTER_SLOT_COUNT, slotSnapshot } from "../character/slots";
import type { OpenCreateDrawerContext } from "../CreateDrawerContext";
import { generateDetail, type DetailValue } from "../detail/DetailFields";
import type { PromptEntry } from "../tags/promptPackEntries";
import { buildRetouchRequest, readBlobBase64 } from "../retouch/request";
import type { useRetouchState } from "../retouch/useRetouchState";
import type { useActiveJobs } from "../queue/useActiveJobs";
import { errorMessages } from "../requestError";
import { BATCH_COUNT_MAX, parseBatchCount } from "./BatchCountField";
import { composeRegionParts, composeTags } from "./composePrompt";
import type { ImageSizeValue } from "./reuseHelpers";
import {
  newestJob, presetLorasFor, REPEAT_CHECK_LIMIT, repeatsJob, sameImageSettings, sendsJob, sendsUpload,
} from "./repeatJob";
import { planSeeds } from "./seedPlan";
import type { SeedMode } from "./SeedField";
import type { SourceImageValue } from "./SourceImageField";
import { fallbackRequestInputs, readFileBase64, sourceForPreset } from "./sourceHelpers";
import {
  BatchStopped,
  consecutiveSeeds,
  DISABLED_IMG2IMG_PRESET_NOTICE,
  DISABLED_LORA_PRESET_NOTICE,
  failureNotices,
  isVariationJob,
  NO_MODEL_NOTICE,
  NO_RETOUCH_NOTICE,
  observeGenerateSubmitFocus,
  withoutVariation,
  type PreparedSubmit,
  type RegenerateSubmit,
} from "./submitHelpers";
import type { useCharacterCast } from "./useCharacterCast";

type SetState<T> = Dispatch<SetStateAction<T>>;
type RetouchState = ReturnType<typeof useRetouchState>;
type Rating = NonNullable<Preset["rating"]>;

const INVALID_COUNT_NOTICE: Notice = { key: "generate.images.invalid", params: { max: BATCH_COUNT_MAX } };

/**
 * What the submit reads of the form and what it sets. The form keeps the state, so each value is what the fields hold at
 * this render and each setter or ref is the form's own; the pipeline owns nothing that outlives a press of Generate.
 */
export type CreateSubmitDeps = {
  // What the form holds.
  mode: RetouchState["mode"];
  noModelDeployed: boolean;
  selectedPreset: Preset | undefined;
  retouchState: RetouchState;
  batchCount: string;
  seedMode: SeedMode;
  castAtSubmit: ReturnType<typeof useCharacterCast>["castAtSubmit"];
  styleTags: string[];
  negativeTags: string[];
  tagGroups: PromptEntry[];
  selectedGroupIds: string[];
  selectedGroupTags: (kind: PromptEntry["kind"]) => string[];
  ratingMap: Rating;
  ratingTags: Rating[string] | undefined;
  ratingReused: boolean;
  ratingLevel: string;
  sizeError: Notice | null;
  detailBlocked: Notice | null;
  detailSent: boolean;
  detailSteps: DetailValue[] | null;
  fallbackInputs: Job["inputs"];
  fallbackWorkflow: string;
  reusedSettings: { readonly current: Job | null };
  reusedParams: Record<string, unknown>;
  variationOffered: boolean;
  variationActive: boolean;
  variationStrengthValue: number | null;
  strengthBounds: { min: number; max: number };
  variationSeed: string;
  variationSeedMode: SeedMode;
  variationSeedMax: number;
  source: SourceImageValue | null;
  denoise: number | null;
  characterLayout: "blend" | "side_by_side";
  imageSize: ImageSizeValue;
  // What it sets, and the locks and refs it shares with the rest of the form.
  mountedRef: { readonly current: boolean };
  submittingRef: MutableRefObject<boolean>;
  submitButtonRef: { readonly current: HTMLButtonElement | null };
  repeatSubmitRef: { readonly current: PreparedSubmit | null };
  reuseGroupsPendingRef: { readonly current: boolean };
  reuseCastPendingRef: { readonly current: boolean };
  openCreateDrawerRef: { readonly current: ContextType<typeof OpenCreateDrawerContext> };
  activeJobsRef: ReturnType<typeof useActiveJobs>["activeJobsRef"];
  receiveJob: ReturnType<typeof useActiveJobs>["receiveJob"];
  closeCreateDrawer: () => void;
  setSubmitting: SetState<boolean>;
  setRepeatSubmit: (next: PreparedSubmit | null) => void;
  setErrors: SetState<Notice[]>;
  setSeed: SetState<string>;
  setVariationSeed: SetState<string>;
  setRestoreGenerateFocusAfterPost: SetState<boolean | null>;
  setRegenerateStop: SetState<Notice[] | null>;
};

/** The Create form's submit: Generate's request built from the form, posted as a batch under the submit lock, with the repeat check and its confirmation. */
export function useCreateSubmit(deps: CreateSubmitDeps) {
  const {
    mode, noModelDeployed, selectedPreset, retouchState, batchCount, seedMode, castAtSubmit, styleTags, negativeTags,
    tagGroups, selectedGroupIds, selectedGroupTags, ratingMap, ratingTags, ratingReused, ratingLevel, sizeError,
    detailBlocked, detailSent, detailSteps, fallbackInputs, fallbackWorkflow, reusedSettings, reusedParams,
    variationOffered, variationActive, variationStrengthValue, strengthBounds, variationSeed, variationSeedMode,
    variationSeedMax, source, denoise, characterLayout, imageSize, mountedRef, submittingRef, submitButtonRef,
    repeatSubmitRef, reuseGroupsPendingRef, reuseCastPendingRef, openCreateDrawerRef, activeJobsRef, receiveJob,
    closeCreateDrawer, setSubmitting, setRepeatSubmit, setErrors, setSeed, setVariationSeed,
    setRestoreGenerateFocusAfterPost, setRegenerateStop,
  } = deps;
  const {
    source: retouchSource, mask: retouchMask, sourceOrigin: retouchSourceOrigin, maskDetailOn, maskDetailValue,
  } = retouchState;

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
    const plan = planSeeds({ mode: seedMode, typed: String(formData.get("seed") ?? ""), images, keepFirst: false, draw: randomSeed });
    if ("error" in plan) {
      setErrors([plan.error]);
      return;
    }
    if (plan.shown !== null) flushSync(() => setSeed(plan.shown!));
    const { seed: numericSeed, seeds } = plan;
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
    // With a variation every job keeps the first job's seed and varies its variation seed, so only one seed is drawn.
    const plan = planSeeds({ mode: seedMode, typed: String(formData.get("seed") ?? ""), images, keepFirst: variationActive, draw: randomSeed });
    if ("error" in plan) {
      setErrors([plan.error]);
      return false;
    }
    if (plan.shown !== null) flushSync(() => setSeed(plan.shown!));
    const { seed: numericSeed, seeds } = plan;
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
      ...(detailSent && submittedSource === null ? { detail: generateDetail(detailSteps!) } : {}),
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

  return { submitForm, cancelRepeatSubmit, confirmRepeatSubmit };
}
