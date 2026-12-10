import { createContext, useContext, useMemo } from "react";
import type { Job } from "../../api/client";

/** Tags to append to a field of the form, as the Reverse tags tool sends them: already spelled for a prompt. */
export type TagsToAdd = { field: "prompt" | "negative"; tags: string[] };

/** An image of a recorded job, which a request offers the Create form as its source image. */
export type ImageSource = { kind: "image"; job_id: string; index: number };

/**
 * What a reader of a recorded job asks of the Create form: the viewer, a job tile's menu and a queue row's details.
 * Each request is one-shot: App holds it until the form consumes it, and the form clears only the request it
 * consumed, so a request is never replayed (see `clearConsumedRequest` in App). A missing request hides only the
 * controls that were already conditional on it (Regenerate, Generate variations, Detail, a queue row's Reuse
 * settings); the viewer offers Reuse settings, Use as source image and Retouch either way.
 */
export interface CreateRequests {
  /** Reuse settings: the job's settings restored into the form. */
  onReuse?: (job: Job) => void;
  /** Regenerate: the job's settings restored with a random seed and submitted. */
  onRegenerate?: (job: Job) => void;
  /** Generate variations: the job's settings with its seed fixed and a variation strength, filled into the form and not posted. */
  onGenerateVariations?: (job: Job) => void;
  onUseSource?: (source: ImageSource) => void;
  onRetouch?: (source: ImageSource) => void;
  /** A detail job the viewer created, for the generate panel's queue to follow. */
  onDetailCreated?: (job: Job) => void;
  /** Add tags: the Reverse tags tool's tags appended to a text field of the form. */
  onAddTags?: (request: TagsToAdd) => void;
}

/** Provided by App; without a provider no request is listened to. */
export const CreateRequestsContext = createContext<CreateRequests>({});

/**
 * The requests to the Create form, as the context gives them with `overrides` over them: a request an override
 * names wins, so a component can be given its own, as a test or a host that is not under App does.
 */
export function useCreateRequests(overrides: CreateRequests = {}): CreateRequests {
  const inherited = useContext(CreateRequestsContext);
  const { onReuse, onRegenerate, onGenerateVariations, onUseSource, onRetouch, onDetailCreated, onAddTags } = overrides;
  return useMemo(() => ({
    onReuse: onReuse ?? inherited.onReuse,
    onRegenerate: onRegenerate ?? inherited.onRegenerate,
    onGenerateVariations: onGenerateVariations ?? inherited.onGenerateVariations,
    onUseSource: onUseSource ?? inherited.onUseSource,
    onRetouch: onRetouch ?? inherited.onRetouch,
    onDetailCreated: onDetailCreated ?? inherited.onDetailCreated,
    onAddTags: onAddTags ?? inherited.onAddTags,
  }), [inherited, onReuse, onRegenerate, onGenerateVariations, onUseSource, onRetouch, onDetailCreated, onAddTags]);
}
