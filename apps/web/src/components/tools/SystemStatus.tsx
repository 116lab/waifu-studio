import { useEffect, useState } from "react";
import {
  Badge,
  Box,
  Button,
  Drawer,
  Group,
  Loader,
  Stack,
  Text,
} from "@mantine/core";
import { ApiError, getStatus, type StatusResponse } from "../../api/client";
import type { components } from "../../api/schema";
import { formatNotice, useI18n, type Notice, type Translate } from "../../i18n/index";
import { apiErrorNotice } from "../requestError";
import {
  CopyableCommand,
  copySafely,
  formatGibibytes,
  wrapAnywhere,
} from "./commandKit";

export { copySafely, formatGibibytes };

type QueueStatus = components["schemas"]["QueueStatus"];

export type PresenceBadge = {
  label: "found" | "missing" | "unknown";
  color: "green" | "red" | "gray";
};

export function formatQueueText(t: Translate, queue: QueueStatus | null): string {
  return queue === null
    ? t("system.queueUnknown")
    : t("system.queue", { running: queue.running, pending: queue.pending });
}

export function presenceBadge(present: boolean | null): PresenceBadge {
  if (present === true) return { label: "found", color: "green" };
  if (present === false) return { label: "missing", color: "red" };
  return { label: "unknown", color: "gray" };
}

function Presence({ present }: { present: boolean | null }) {
  const { t } = useI18n();
  const { label, color } = presenceBadge(present);
  return <Badge color={color} variant="light">{t(`system.presence.${label}`)}</Badge>;
}

function StatusSections({ status }: { status: StatusResponse }) {
  const { t, locale } = useI18n();
  const { backend, deployment } = status;

  return (
    <Stack gap="md">
      <Box component="section" aria-labelledby="system-status-backend-heading">
        <Stack gap="xs">
          <Text id="system-status-backend-heading" component="h3" fw={600}>{t("system.backend")}</Text>
          <Badge color={backend.reachable ? "green" : "red"} variant="light">
            {backend.reachable ? t("system.comfyReachable") : t("system.comfyUnreachable")}
          </Badge>
          <Text>{t("system.comfyVersion", { version: backend.backend_version ?? t("system.unknown") })}</Text>
          <Text>{t("system.pytorchVersion", { version: backend.pytorch_version ?? t("system.unknown") })}</Text>
          <Stack gap={4} aria-label={t("system.devices")}>
            {backend.devices.length === 0 ? (
              <Text>{t("system.noGpu")}</Text>
            ) : (
              backend.devices.map((device, index) => (
                <Text key={`${index}:${device.name}`} style={wrapAnywhere}>
                  {t("system.device", {
                    name: device.name,
                    free: formatGibibytes(device.vram_free, locale),
                    total: formatGibibytes(device.vram_total, locale),
                  })}
                </Text>
              ))
            )}
          </Stack>
          <Text>{formatQueueText(t, backend.queue)}</Text>
        </Stack>
      </Box>

      <Box component="section" aria-labelledby="system-status-deployment-heading">
        <Stack gap="xs">
          <Text id="system-status-deployment-heading" component="h3" fw={600}>{t("system.deployment")}</Text>
          <Text style={wrapAnywhere}>{t("system.defaultModel", { name: deployment.default ?? t("common.none") })}</Text>
          {deployment.presets.length === 0 && (
            <Text>{t("system.noDeployment")}</Text>
          )}
          {deployment.presets.map((preset) => (
            <Stack key={preset.name} gap={4}>
              <Group gap="xs">
                <Text style={wrapAnywhere}>{t("system.presetModel", { preset: preset.name, model: preset.model })}</Text>
                <Presence present={preset.model_present} />
              </Group>
              {preset.loras.map((lora) => (
                <Group key={`${preset.name}:${lora.name}`} gap="xs" pl="md">
                  <Text style={wrapAnywhere}>{t("system.lora", { name: lora.name })}</Text>
                  <Presence present={lora.present} />
                </Group>
              ))}
            </Stack>
          ))}
        </Stack>
      </Box>
    </Stack>
  );
}

function Remediation({ status, onOpenModels }: {
  status: StatusResponse | null;
  onOpenModels: (opener: HTMLElement) => void;
}) {
  const { t } = useI18n();
  const missingModels = status?.deployment.presets.some(
    (preset) => preset.model_present === false,
  ) ?? false;
  const missingLoraNames = Array.from(new Set(
    status?.deployment.presets.flatMap((preset) =>
      preset.loras
        .filter((lora) => lora.present === false)
        .map((lora) => lora.name),
    ) ?? [],
  ));

  return (
    <Box component="section" aria-labelledby="system-status-remediation-heading">
      <Stack gap="xs">
        <Text id="system-status-remediation-heading" component="h3" fw={600}>
          {t("system.remediation")}
        </Text>
        {status !== null && !status.backend.reachable && (
          <>
            <CopyableCommand command="docker compose ps" />
            <CopyableCommand command="make up" />
          </>
        )}
        {missingModels && (
          <>
            <Button variant="light" onClick={(event) => onOpenModels(event.currentTarget)}>{t("system.openModels")}</Button>
            <Text>{t("system.fetchModels")}</Text>
            <CopyableCommand command="scripts/fetch-models.sh" />
          </>
        )}
        {missingLoraNames.length > 0 && (
          <Stack gap="xs">
            <Button variant="light" onClick={(event) => onOpenModels(event.currentTarget)}>{t("system.openModels")}</Button>
            {missingLoraNames.map((name) => (
              <Stack key={name} gap={4}>
                <Text style={wrapAnywhere}>{t("system.localPath", { name })}</Text>
              </Stack>
            ))}
          </Stack>
        )}
        <Text>{t("system.settings")}</Text>
      </Stack>
    </Box>
  );
}

/**
 * The failed read with the API error's message chosen by its code or its own error text, or
 * without it when the error has neither. An ApiError without errors carries only the client's own
 * message, which is never shown.
 */
function loadErrorNotice(error: unknown): Notice {
  const detail = error instanceof ApiError ? apiErrorNotice(error) : undefined;
  return detail === undefined
    ? { key: "system.loadFailed" }
    : { key: "system.loadFailedDetail", params: { error: detail } };
}

export default function SystemStatus({
  opened,
  onClose,
  onOpenModels,
}: {
  opened: boolean;
  onClose: () => void;
  onOpenModels: (opener: HTMLElement) => void;
}) {
  const { t } = useI18n();
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);

  useEffect(() => {
    if (!opened) {
      setStatus(null);
      setError(null);
      setLoading(false);
      return;
    }

    let active = true;
    setLoading(true);
    void getStatus()
      .then((result) => {
        if (active) setStatus(result);
      })
      .catch((requestError: unknown) => {
        if (active) setError(requestError);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [opened, refreshToken]);

  function refresh() {
    setLoading(true);
    setStatus(null);
    setError(null);
    setRefreshToken((current) => current + 1);
  }

  return (
    <Drawer
      opened={opened}
      onClose={onClose}
      title={t("system.title")}
      position="right"
      size="md"
      closeButtonProps={{ "aria-label": t("common.close") }}
      transitionProps={{ duration: 0 }}
      data-testid="system-status-drawer"
    >
      <Stack gap="md">
        {loading ? (
          <Group role="status" gap="sm">
            <Loader size="sm" />
            <Text>{t("system.loading")}</Text>
          </Group>
        ) : error !== null ? (
          <Text role="alert">{formatNotice(t, loadErrorNotice(error))}</Text>
        ) : status !== null ? (
          <StatusSections status={status} />
        ) : null}
        <Remediation
          status={!loading && error === null ? status : null}
          onOpenModels={onOpenModels}
        />
        <Group justify="flex-end">
          <Button onClick={refresh} disabled={loading}>{t("common.refresh")}</Button>
        </Group>
      </Stack>
    </Drawer>
  );
}
