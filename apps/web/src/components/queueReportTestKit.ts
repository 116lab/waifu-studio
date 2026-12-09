import type { Job } from "../api/client";
import type { GenerationQueueReport } from "./queue/GenerationQueueContext";

/** A queue report as the generate panel sends it with nothing ticked and no batch under way. */
export function queueReport(jobs: Job[], overrides: Partial<GenerationQueueReport> = {}): GenerationQueueReport {
  return {
    jobs,
    requestCancel: () => undefined,
    selectedIds: new Set(),
    setSelected: () => undefined,
    clearSelection: () => undefined,
    requestBatchCancel: () => undefined,
    batchConfirming: false,
    batchRunning: false,
    batchNotice: null,
    cancelFailures: [],
    readFailure: null,
    ...overrides,
  };
}
