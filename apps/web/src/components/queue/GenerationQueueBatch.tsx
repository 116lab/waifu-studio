import { Button, Checkbox, Group, Text } from "@mantine/core";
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

/**
 * The last batch's result, or why the last single cancel failed. It stays mounted with the queue, also while empty, so a result that
 * appears in it is announced; a live region added with its text is often not.
 */
export function QueueBatchNotice({ queue, className }: { queue: GenerationQueueReport; className?: string }) {
  const { t } = useI18n();
  const notice = queue.cancelFailure ?? queue.batchNotice;
  return (
    <Text size="xs" aria-live="polite" aria-atomic="true" role={queue.cancelFailure === null ? undefined : "alert"}
      c={queue.cancelFailure === null ? undefined : "red"} className={className}>
      {notice === null ? null : formatNotice(t, notice)}
    </Text>
  );
}
