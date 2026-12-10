import { createContext, useContext, type RefObject } from "react";
import type { Job } from "../../api/client";
import type { GenerationQueueReport } from "./GenerationQueueContext";

/**
 * What the queue shows and does, from the provider above the layout: the top bar's popover and the
 * inline queue read it. `null` when no provider is mounted.
 */
export const QueueReportContext = createContext<GenerationQueueReport | null>(null);

/**
 * What the Create form and the inline queue ask of the queue; every member keeps its identity, so a tick of
 * the queue renders no part of the form. The form reads `receiveJob` and `activeJobsRef`; only `InlineQueue` reads `headingRef`.
 */
export interface QueueHost {
  /** Takes in a read of a job created elsewhere or just posted, which the queue then follows. */
  receiveJob: (job: Job) => void;
  /** The jobs the queue holds, by id, for the repeat check; read at submit time, never rendered. */
  activeJobsRef: RefObject<Map<string, Job>>;
  /** The heading of the inline queue, where focus goes back to once a batch confirmation's opener has left. */
  headingRef: RefObject<HTMLHeadingElement | null>;
}

export const QueueHostContext = createContext<QueueHost | null>(null);

export function useQueueReport(): GenerationQueueReport | null {
  return useContext(QueueReportContext);
}

/** The host the Create form follows its jobs with; a form without a provider above it would post jobs nothing follows, so it fails. */
export function useQueueHost(): QueueHost {
  const host = useContext(QueueHostContext);
  if (host === null) throw new Error("GeneratePanel needs a QueueProvider");
  return host;
}
