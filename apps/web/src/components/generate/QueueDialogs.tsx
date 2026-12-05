import type { RefObject } from "react";
import { Box, Button, Group, List, Modal, Text, Title, getDefaultZIndex } from "@mantine/core";
import type { Job } from "../../api/client";
import { useI18n } from "../../i18n";
import type { GenerationQueueReport } from "../GenerationQueueContext";
import { QueueBatchActions, QueueBatchNotice, QueueSelectBox } from "../GenerationQueueBatch";
import { inputText } from "./reuseHelpers";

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

type QueueDialogsProps = {
  cancelId: string | null;
  setCancelId: (id: string | null) => void;
  cancelling: boolean;
  cancelGeneration: () => Promise<void>;
  batchCancelIds: readonly string[] | null;
  batchRunning: boolean;
  closeBatchCancel: () => void;
  cancelBatch: () => Promise<void>;
  repeatOpen: boolean;
  cancelRepeatSubmit: () => void;
  confirmRepeatSubmit: () => Promise<void>;
};

/** The confirmations the panel asks for: to cancel one job, to cancel the ticked jobs, and to post a repeat of the newest. */
export function QueueDialogs({
  cancelId, setCancelId, cancelling, cancelGeneration, batchCancelIds, batchRunning, closeBatchCancel, cancelBatch,
  repeatOpen, cancelRepeatSubmit, confirmRepeatSubmit,
}: QueueDialogsProps) {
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

      <Modal opened={repeatOpen} onClose={cancelRepeatSubmit} returnFocus={false}
        title={t("generate.repeat.title")} closeButtonProps={{ "aria-label": t("common.close") }}
        transitionProps={{ duration: 0 }} centered>
        <Text size="sm">{t("generate.repeat.body")}</Text>
        <Group justify="flex-end" mt="md">
          <Button variant="default" data-autofocus onClick={cancelRepeatSubmit}>{t("common.cancel")}</Button>
          <Button onClick={() => void confirmRepeatSubmit()}>{t("generate.repeat.confirm")}</Button>
        </Group>
      </Modal>
    </>
  );
}
