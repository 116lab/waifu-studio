import { useState } from "react";
import { Button, Group, Modal, Stack, Text } from "@mantine/core";
import { ApiError, createJob, type Job } from "../../api/client";
import { formatNotice, useI18n, type Notice } from "../../i18n";
import { apiErrorNotices, requestError } from "../requestError";
import {
  DetailStepList, defaultDetailValue, detailBlockedReason, detailJobRequest, type DetailOptions, type DetailValue,
} from "./DetailFields";

/**
 * The viewer's Detail form for one image: its detail steps, each with a detector, denoise and threshold, which
 * submit a new job that runs them in order on the image with the preset's detail workflow. A refused request is
 * shown in the form, which stays open.
 */
export function DetailDialog({ opened = true, job, index, detail, onClose, onCreated }: {
  opened?: boolean;
  job: Job;
  index: number;
  detail: DetailOptions;
  onClose: () => void;
  onCreated: (created: Job) => void;
}) {
  const { t } = useI18n();
  const [steps, setSteps] = useState<DetailValue[]>(() => [defaultDetailValue(detail)]);
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<Notice[]>([]);
  const blocked = detailBlockedReason(detail, steps);

  async function submit() {
    if (blocked !== null || submitting) return;
    setSubmitting(true);
    setErrors([]);
    try {
      const created = await createJob(detailJobRequest(job, index, detail, steps), crypto.randomUUID());
      onCreated(created);
    } catch (error) {
      const notices = error instanceof ApiError ? apiErrorNotices(error) : [];
      setErrors(notices.length > 0 ? notices : [error instanceof TypeError ? { key: "generate.unreachable" } : requestError(error)]);
      setSubmitting(false);
    }
  }

  return <Modal opened={opened} onClose={onClose} centered title={t("detail.dialog.title", { image: index + 1 })} transitionProps={{ duration: 0 }}
    closeButtonProps={{ "aria-label": t("common.close") }}>
    <Stack gap="md" data-testid="detail-dialog">
      <Text size="sm" c="dimmed">{t("detail.dialog.body")}</Text>
      <DetailStepList detail={detail} steps={steps} onChange={setSteps} disabled={submitting} />
      {errors.length > 0 && <Stack gap={4} role="alert">
        {errors.map((error, position) => <Text key={position} size="sm" c="red">{formatNotice(t, error)}</Text>)}
      </Stack>}
      {blocked !== null && detail.detectors.length > 0 && <Text size="xs" c="dimmed">{formatNotice(t, blocked)}</Text>}
      <Group justify="flex-end" wrap="wrap">
        <Button variant="default" onClick={onClose}>{t("common.cancel")}</Button>
        <Button onClick={() => void submit()} disabled={blocked !== null} loading={submitting}>{t("detail.submit")}</Button>
      </Group>
    </Stack>
  </Modal>;
}
