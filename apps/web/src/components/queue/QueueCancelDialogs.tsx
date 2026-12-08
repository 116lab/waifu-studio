import type { RefObject } from "react";
import { Box, Button, Group, List, Modal, Text, Title, getDefaultZIndex } from "@mantine/core";
import type { Job } from "../../api/client";
import { useI18n } from "../../i18n";
import type { GenerationQueueReport } from "./GenerationQueueContext";
import { QueueBatchActions, QueueBatchNotice, QueueSelectBox } from "./GenerationQueueBatch";
import { inputText } from "../jobs/inputText";

type InlineQueueProps = {
  /** What the queue shows and does; the list, whether a batch runs and the cancel of one job come from it. */
  queue: GenerationQueueReport;
  headingRef: RefObject<HTMLHeadingElement | null>;
};

/** The queue the standalone panel shows inline, as the top bar's popover shows it otherwise. */
export function InlineQueue({ queue, headingRef }: InlineQueueProps) {
  const { t } = useI18n();
  const queuePreset = (queued: Job) => queued.preset ?? t("queue.preset.none");
  const queueState = (queued: Job) => queued.state === "running" ? t("queue.state.running") : t("queue.state.queued");
  return (
    <Box component="section" aria-label={t("queue.strip.label")}>
      <Title order={3} ref={headingRef} tabIndex={-1}>{t("queue.strip.title", { count: queue.jobs.length })}</Title>
      <QueueBatchActions queue={queue} fallback={() => [headingRef.current]} />
      <QueueBatchNotice queue={queue} />
      <List>
        {queue.jobs.map((queued) => {
          const excerpt = inputText(queued.inputs.prompt).slice(0, 80);
          return (
            <List.Item key={queued.id}>
              <QueueSelectBox job={queued} label={excerpt} selected={queue.selectedIds.has(queued.id)} disabled={queue.batchRunning} setSelected={queue.setSelected} />
              <Text size="sm">{excerpt} · {queuePreset(queued)} · {queueState(queued)}</Text>
              <Button size="xs" color="red" variant="light" disabled={queue.batchRunning}
                onClick={() => queue.requestCancel(queued.id)}>{t("queue.cancel")}</Button>
            </List.Item>
          );
        })}
      </List>
    </Box>
  );
}

type QueueCancelDialogsProps = {
  cancelId: string | null;
  setCancelId: (id: string | null) => void;
  cancelling: boolean;
  cancelGeneration: () => Promise<void>;
  batchCancelIds: readonly string[] | null;
  batchRunning: boolean;
  closeBatchCancel: () => void;
  cancelBatch: () => Promise<void>;
};

/** The confirmations the panel asks for to cancel jobs: one job, and the ticked jobs. */
export function QueueCancelDialogs({
  cancelId, setCancelId, cancelling, cancelGeneration, batchCancelIds, batchRunning, closeBatchCancel, cancelBatch,
}: QueueCancelDialogsProps) {
  const { t } = useI18n();
  return (
    <>
      <Modal opened={cancelId !== null} onClose={() => { if (!cancelling) setCancelId(null); }}
        title={t("queue.confirm.title")} closeButtonProps={{ "aria-label": t("common.close") }}
        transitionProps={{ duration: 0 }} centered>
        <Group justify="flex-end">
          <Button disabled={cancelling} onClick={() => setCancelId(null)}>{t("queue.confirm.keep")}</Button>
          <Button color="red" disabled={cancelling} onClick={() => void cancelGeneration()}>{t("queue.confirm.delete")}</Button>
        </Group>
      </Modal>

      {/* Above the top bar's queue popover, which stays open beneath it to show the batch's result. */}
      <Modal opened={batchCancelIds !== null} onClose={closeBatchCancel} returnFocus={false}
        zIndex={getDefaultZIndex("popover") + 1}
        title={t("queue.batch.confirm.title", { count: batchCancelIds?.length ?? 0 })}
        closeButtonProps={{ "aria-label": t("common.close") }}
        transitionProps={{ duration: 0 }} centered>
        <Group justify="flex-end">
          <Button disabled={batchRunning} onClick={closeBatchCancel}>{t("queue.batch.confirm.keep")}</Button>
          <Button color="red" disabled={batchRunning} loading={batchRunning}
            onClick={() => void cancelBatch()}>{t("queue.confirm.delete")}</Button>
        </Group>
      </Modal>
    </>
  );
}
