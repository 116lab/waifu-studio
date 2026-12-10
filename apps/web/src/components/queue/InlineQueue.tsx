import { useContext } from "react";
import { Box, Button, List, Text, Title } from "@mantine/core";
import type { Job } from "../../api/client";
import { useI18n } from "../../i18n";
import { QueueBatchActions, QueueBatchNotice, QueueSelectBox } from "./GenerationQueueBatch";
import { QueueHostContext, useQueueReport } from "./QueueContext";
import { inputText } from "../jobs/inputText";

/** The queue a host without the top bar shows inline, as the top bar's popover shows it otherwise; nothing without a provider. */
export function InlineQueue() {
  const { t } = useI18n();
  const queue = useQueueReport();
  const host = useContext(QueueHostContext);
  if (queue === null || host === null) return null;
  const { headingRef } = host;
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
