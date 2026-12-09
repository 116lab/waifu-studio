import { Box, Button, Checkbox, Group, Text } from "@mantine/core";
import type { Job } from "../../api/client";
import { formatNotice, useI18n } from "../../i18n";
import { queuedSelection, type GenerationQueueReport } from "./GenerationQueueContext";

/** A queued row's checkbox, named by the prompt as the row shows it; the running row has none. */
export function QueueSelectBox({ job, label, selected, disabled, setSelected }: {
  job: Job;
  label: string;
  selected: boolean;
  disabled: boolean;
  setSelected: GenerationQueueReport["setSelected"];
}) {
  const { t } = useI18n();
  if (job.state !== "queued") return null;
  return (
    <Checkbox size="md" aria-label={t("queue.select", { prompt: label })}
      checked={selected} disabled={disabled}
      onChange={(event) => setSelected(job.id, event.currentTarget.checked)} />
  );
}

/**
 * Cancel selected (N) and Clear selection while a queued job is ticked, and Cancel all queued (N)
 * from two queued jobs; `fallback` names where focus goes once the opener has gone.
 */
export function QueueBatchActions({ queue, fallback }: {
  queue: GenerationQueueReport;
  fallback: () => readonly (HTMLElement | null)[];
}) {
  const { t } = useI18n();
  const { queued, selected } = queuedSelection(queue);
  if (selected.length === 0 && queued.length < 2) return null;
  return (
    <Group gap="xs">
      {selected.length > 0 && (
        <>
          <Button size="xs" color="red" variant="light" disabled={queue.batchRunning}
            onClick={(event) => queue.requestBatchCancel(selected.map((job) => job.id), event.currentTarget, fallback)}>
            {t("queue.batch.cancelSelected", { count: selected.length })}
          </Button>
          <Button size="xs" variant="subtle" disabled={queue.batchRunning}
            onClick={queue.clearSelection}>{t("common.clearSelection")}</Button>
        </>
      )}
      {queued.length >= 2 && (
        <Button size="xs" color="red" variant="subtle" disabled={queue.batchRunning}
          onClick={(event) => queue.requestBatchCancel(queued.map((job) => job.id), event.currentTarget, fallback)}>
          {t("queue.batch.cancelAll", { count: queued.length })}
        </Button>
      )}
    </Group>
  );
}

/** How many failed cancels are named one by one; the rest are counted. */
export const FAILURES_SHOWN = 3;

/**
 * One line when the queue could not be read, then the last batch's result, and under it a line for each job the
 * api refused to cancel, a single cancel's or the batch's, up to `FAILURES_SHOWN` and then “and N more”. With any
 * failure the whole block is one red alert, since the user has to act; otherwise it is a polite live region. It
 * stays mounted with the queue, also while empty, so a result that appears in it is announced; a live region
 * added with its text is often not.
 */
export function QueueBatchNotice({ queue, className }: { queue: GenerationQueueReport; className?: string }) {
  const { t } = useI18n();
  const failures = queue.cancelFailures;
  const readFailure = queue.readFailure;
  const alert = failures.length > 0 || readFailure !== null;
  return (
    <Box aria-live={alert ? undefined : "polite"} aria-atomic="true" role={alert ? "alert" : undefined} className={className}>
      {queue.batchNotice === null ? null
        : <Text size="xs" c={alert ? "red" : undefined}>{formatNotice(t, queue.batchNotice)}</Text>}
      {readFailure !== null && <Text size="xs" c="red">{formatNotice(t, readFailure)}</Text>}
      {failures.slice(0, FAILURES_SHOWN).map((failure, index) => (
        <Text key={index} size="xs" c="red">{formatNotice(t, failure)}</Text>
      ))}
      {failures.length > FAILURES_SHOWN
        && <Text size="xs" c="red">{t("queue.cancel.failedMore", { count: failures.length - FAILURES_SHOWN })}</Text>}
    </Box>
  );
}
