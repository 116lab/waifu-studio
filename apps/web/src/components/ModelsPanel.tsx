import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useMediaQuery } from "@mantine/hooks";
import {
  Alert,
  Anchor,
  Badge,
  Box,
  Button,
  Drawer,
  Group,
  Modal,
  Paper,
  Progress,
  Stack,
  Table,
  Text,
  TextInput,
} from "@mantine/core";
import {
  ApiError,
  cancelModels,
  downloadModel,
  getModels,
  LOCAL_ORIGIN_TOKEN_ERROR,
  verifyModel,
  type ApiErrorCode,
  type ModelRow,
  type ModelsListResponse,
} from "../api/client";
import { formatNotice, hasMessage, useI18n, type Notice, type Translate } from "../i18n";
import { apiErrorMessage } from "./requestError";
import { StatusBlock } from "./ui/StatusBlock";
import {
  CopyableCommand,
  formatGibibytes,
  wrapAnywhere,
} from "./commandKit";

const MIN_ADMIN_TOKEN_LENGTH = 24;

// A cell wraps at its spaces, and a token wider than its column, such as a URL in a licence, the env-var name in
// a state's token hint or an unknown kind, breaks instead of widening the cell or running under the one
// beside it: the table's columns have set widths, and a card's value is a grid cell that may shrink. Only a
// file name, which has no words, may break anywhere (`wrapAnywhere`). The Kind column is wide enough for
// the longest known kind, so a known kind never breaks inside a word.
const wrapWords = { overflowWrap: "break-word" } as const;

/**
 * The translated name of a model's kind, state or failure reason; a value the catalogs do not
 * know is shown as the API sent it.
 */
function valueLabel(t: Translate, group: "kind" | "state" | "reason", value: string): string {
  const key = `models.${group}.${value}`;
  return hasMessage(key) ? t(key) : value;
}

function stateColor(state: ModelRow["state"]): string {
  if (state === "verified" || state === "present") return "green";
  if (state === "failed" || state === "wrong_size") return "red";
  if (state === "downloading" || state === "partial") return "blue";
  if (state === "missing") return "orange";
  return "gray";
}

function HelperMessage({ helper }: { helper: ModelsListResponse["helper"] }) {
  const { t } = useI18n();
  if (helper === "unreachable") {
    return (
      <Alert color="yellow" title={t("models.helper.unreachable")}>
        <Stack gap="xs">
          <CopyableCommand command="docker compose --profile models up -d models-helper" wrapCode />
          <Text size="sm">{t("models.helper.idle")}</Text>
        </Stack>
      </Alert>
    );
  }
  if (helper === "stale") {
    return (
      <Alert color="yellow" title={t("models.helper.stale")}>
        <Stack gap="xs">
          <Text size="sm">{t("models.helper.staleRepository")}</Text>
          <CopyableCommand command="docker compose --profile models up -d --build models-helper" wrapCode />
          <Text size="sm">{t("models.helper.staleLocal")}</Text>
          <CopyableCommand command="docker compose restart api" wrapCode />
          <Text size="sm">{t("models.helper.staleOlder")}</Text>
        </Stack>
      </Alert>
    );
  }
  if (helper === "rejected") {
    return <Alert color="red">{t("models.helper.rejected")}</Alert>;
  }
  return null;
}

type ActionError = { message: Notice; refresh: boolean };

// An error without a code, such as a proxy's error page, is read by its status alone.
const STATUS_CODES: Partial<Record<number, ApiErrorCode>> = {
  403: "forbidden",
  404: "unknown_model",
  502: "helper_rejected",
  503: "helper_unreachable",
};

/**
 * A model action error as a fixed message chosen by its code, never the response's text; an
 * error whose code is shown with or as its text, or that has no code, shows “Request failed.”.
 */
function mapActionError(error: unknown): ActionError {
  const requestFailed: ActionError = { message: { key: "common.requestFailed" }, refresh: false };
  if (!(error instanceof ApiError)) return requestFailed;
  if (error.errors.includes(LOCAL_ORIGIN_TOKEN_ERROR)) return { message: { key: "models.action.ownOrigin" }, refresh: false };
  const code = error.code ?? STATUS_CODES[error.status];
  const message = apiErrorMessage(code, error.params);
  return message === undefined ? requestFailed : { message, refresh: code === "models_lock_stale" };
}

function ModelState({ row }: { row: ModelRow }) {
  const { t, locale } = useI18n();
  return (
    <Stack gap={4}>
      <Group gap="xs">
        <Badge color={stateColor(row.state)} variant="light">
          {row.operation === "verify" ? t("models.state.verifying") : valueLabel(t, "state", row.state)}
        </Badge>
        {row.needed && <Badge color="violet" variant="light">{t("models.needed")}</Badge>}
      </Group>
      {row.state === "downloading" && (
        <Stack gap={4}>
          <Progress
            aria-label={t(
              row.operation === "verify" ? "models.progress.verify" : "models.progress.download",
              { filename: row.filename },
            )}
            value={row.total === null || row.total <= 0
              ? 0
              : Math.min(100, Math.max(0, ((row.bytes_done ?? 0) / row.total) * 100))}
          />
          <Text size="sm">
            {t("models.progress.bytes", {
              done: formatGibibytes(row.bytes_done ?? 0, locale),
              total: formatGibibytes(row.total ?? 0, locale),
            })}
          </Text>
        </Stack>
      )}
      {row.state === "failed" && row.reason !== null && (
        <Text size="sm">{valueLabel(t, "reason", row.reason)}</Text>
      )}
      {row.needs_token && (
        <Text size="sm">{t("models.needsToken")}</Text>
      )}
    </Stack>
  );
}

export default function ModelsPanel({
  opened,
  onClose,
}: {
  opened: boolean;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const [adminToken, setAdminToken] = useState("");
  const [models, setModels] = useState<ModelsListResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [actionError, setActionError] = useState<Notice | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const [silentRequestPending, setSilentRequestPending] = useState(false);
  const [pollFailureCount, setPollFailureCount] = useState(0);
  const [refreshKey, setRefreshKey] = useState(0);
  // The model whose partial download a Cancel and discard asks about; the confirmation names it.
  const [discardFilename, setDiscardFilename] = useState<string | null>(null);
  const requestId = useRef(0);
  const silentRequestId = useRef<number | null>(null);
  const pollFailures = useRef(0);
  const tokenReady = adminToken.length >= MIN_ADMIN_TOKEN_LENGTH;
  // The drawer is 62rem wide, room for the table's 960 px beside its padding; below 62em, where the
  // drawer is the screen's width and narrower than that, the lock rows are cards rather than a table.
  const stacked = useMediaQuery("(max-width: 61.999em)", undefined, { getInitialValueInEffect: false });
  const cardId = useId();

  // `keepError` keeps a shown load failure on the page while it is asked again, so its Retry keeps focus.
  const fetchModels = useCallback((clear = false, force = false, keepError = false) => {
    if (!clear && !force && silentRequestId.current !== null) return;
    const thisRequest = ++requestId.current;
    if (clear) {
      setModels(null);
      setLoading(true);
      if (!keepError) setLoadError(false);
      pollFailures.current = 0;
      setPollFailureCount(0);
    } else {
      silentRequestId.current = thisRequest;
      setSilentRequestPending(true);
    }
    void getModels()
      .then((result) => {
        if (requestId.current === thisRequest) {
          pollFailures.current = 0;
          setPollFailureCount(0);
          setLoadError(false);
          setModels(result);
        }
      })
      .catch(() => {
        if (requestId.current === thisRequest) {
          if (clear) {
            setModels(null);
            setLoadError(true);
          } else {
            const failures = pollFailures.current + 1;
            pollFailures.current = failures;
            setPollFailureCount(failures);
            if (failures >= 3) {
              setModels(null);
              setLoadError(true);
            }
          }
        }
      })
      .finally(() => {
        if (clear && requestId.current === thisRequest) setLoading(false);
        if (silentRequestId.current === thisRequest) {
          silentRequestId.current = null;
          setSilentRequestPending(false);
        }
      });
  }, []);

  useEffect(() => {
    if (!opened) {
      requestId.current += 1;
      setModels(null);
      setLoadError(false);
      setLoading(false);
      setSilentRequestPending(false);
      pollFailures.current = 0;
      setPollFailureCount(0);
      setActionError(null);
      setDiscardFilename(null);
      return;
    }
    fetchModels(true);
    return () => {
      requestId.current += 1;
    };
  }, [opened, refreshKey, fetchModels]);

  const shouldPoll = models !== null && (
    models.busy === true || models.models.some((row) => row.state === "downloading")
  );
  useEffect(() => {
    if (!opened || !shouldPoll) return;
    const timer = window.setInterval(() => fetchModels(), 2000);
    return () => window.clearInterval(timer);
  }, [opened, shouldPoll, fetchModels]);

  // The question names a download that is under way; once its row is gone, finished or changed to a verification, the
  // question closes, so confirming it never cancels whatever else the engine is running by then.
  useEffect(() => {
    if (discardFilename === null || models === null) return;
    const row = models.models.find((candidate) => candidate.filename === discardFilename);
    if (row === undefined || row.state !== "downloading" || row.operation === "verify") setDiscardFilename(null);
  }, [models, discardFilename]);

  function refresh() {
    setActionError(null);
    setLoading(true);
    setModels(null);
    setRefreshKey((current) => current + 1);
  }

  async function runAction(action: () => Promise<unknown>) {
    setActionError(null);
    setActionPending(true);
    try {
      await action();
      fetchModels();
    } catch (error) {
      const mappedError = mapActionError(error);
      setActionError(mappedError.message);
      if (mappedError.refresh) fetchModels(false, true);
    } finally {
      setActionPending(false);
    }
  }

  const helperReachable = models?.helper === "reachable";
  const busy = models?.busy === true;

  function licence(row: ModelRow) {
    return <>
      <Text size="sm">{row.license}</Text>{" "}
      <Anchor className="ws-touch-link" href={row.source_url} target="_blank" rel="noopener noreferrer">{t("models.source")}</Anchor>
    </>;
  }

  /**
   * A row's actions, the same in the table and in a card. In a card, below 62em, the buttons are 36 px
   * tall, the touch size used elsewhere on small screens, and a local LoRA's path takes a line of its own.
   */
  function actions(row: ModelRow, card = false) {
    const size = card ? "sm" : "xs";
    const canDownload = row.downloadable && helperReachable && tokenReady &&
      !busy && !actionPending &&
      ["missing", "partial", "failed", "wrong_size"].includes(row.state);
    const canVerify = helperReachable && tokenReady && !busy && !actionPending &&
      ["present", "verified", "unverified", "wrong_size"].includes(row.state);
    const canCancel = helperReachable && tokenReady && !actionPending &&
      row.state === "downloading";
    return <>
      {row.downloadable ? (
        <Button
          size={size}
          disabled={!canDownload}
          aria-label={t("models.downloadLabel", { filename: row.filename })}
          onClick={() => void runAction(() => downloadModel(row.filename, adminToken))}
        >{t("models.download")}</Button>
      ) : (
        <Stack gap={4} style={card ? { flexBasis: "100%" } : undefined}>
          <Text size="sm" style={wrapAnywhere}>{t("models.localPath", { filename: row.filename })}</Text>
        </Stack>
      )}
      <Button
        size={size}
        variant="light"
        disabled={!canVerify}
        aria-label={t("models.verifyLabel", { filename: row.filename })}
        onClick={() => void runAction(() => verifyModel(row.filename, adminToken))}
      >{t("models.verify")}</Button>
      {row.state === "downloading" && (
        row.operation === "verify" ? (
          <Button
            size={size}
            variant="light"
            disabled={!canCancel}
            aria-label={t("models.cancelVerificationLabel", { filename: row.filename })}
            onClick={() => void runAction(() => cancelModels(false, adminToken))}
          >{t("models.cancelVerification")}</Button>
        ) : (
          <>
            <Button
              size={size}
              variant="light"
              disabled={!canCancel}
              aria-label={t("models.cancelKeepLabel", { filename: row.filename })}
              onClick={() => void runAction(() => cancelModels(false, adminToken))}
            >{t("models.cancelKeep")}</Button>
            <Button
              size={size}
              color="red"
              variant="light"
              disabled={!canCancel}
              aria-label={t("models.cancelDiscardLabel", { filename: row.filename })}
              onClick={() => setDiscardFilename(row.filename)}
            >{t("models.cancelDiscard")}</Button>
          </>
        )
      )}
    </>;
  }

  return (
    <Drawer.Root
      opened={opened}
      onClose={onClose}
      // Escape in the discard confirmation closes it alone, not the drawer under it.
      closeOnEscape={discardFilename === null}
      position="right"
      size="62rem"
      className="ws-touch-targets"
      transitionProps={{ duration: 0 }}
      data-testid="models-drawer"
    >
      <Drawer.Overlay />
      <Drawer.Content>
        {/* Built from its parts so Refresh sits in the header, in view however long the list is; the title alone names the dialog. */}
        <Drawer.Header>
          <Drawer.Title>{t("models.title")}</Drawer.Title>
          <Button size={stacked ? "sm" : "xs"} variant="light" onClick={refresh} disabled={loading || silentRequestPending}>{t("common.refresh")}</Button>
          <Drawer.CloseButton aria-label={t("common.close")} />
        </Drawer.Header>
        <Drawer.Body>
          <Stack gap="md">
            <Group align="flex-end" wrap="nowrap">
              <TextInput
                label={t("models.token.label")}
                type="password"
                autoComplete="new-password"
                value={adminToken}
                onChange={(event) => setAdminToken(event.currentTarget.value)}
                style={{ flex: 1 }}
              />
              <Button
                size="sm"
                variant="light"
                disabled={adminToken.length === 0}
                onClick={() => setAdminToken("")}
              >
                {t("models.token.forget")}
              </Button>
            </Group>
            <Text size="sm">
              {t("models.token.source", { min: MIN_ADMIN_TOKEN_LENGTH })}
            </Text>
            <CopyableCommand command="openssl rand -hex 24" wrapCode />
            {!tokenReady && (
              <Text size="sm" c="dimmed">
                {t("models.token.required", { min: MIN_ADMIN_TOKEN_LENGTH })}
              </Text>
            )}
            {models !== null && <HelperMessage helper={models.helper} />}
            {busy && <Text role="status">{t("models.busy")}</Text>}
            {actionError !== null && (
              <Alert color="red" role="alert" title={t("models.error.title")}>
                <Group justify="space-between" align="center">
                  <Text>{formatNotice(t, actionError)}</Text>
                  <Button size="xs" variant="subtle" aria-label={t("models.error.dismissLabel")} onClick={() => setActionError(null)}>
                    {t("models.error.dismiss")}
                  </Button>
                </Group>
              </Alert>
            )}
            {models !== null && pollFailureCount > 0 && (
              <Alert color="yellow" role="status">
                {t("models.pollFailed")}
              </Alert>
            )}
            {loadError ? (
              <StatusBlock kind="error" retrying={loading} onRetry={() => fetchModels(true, false, true)}>{t("models.loadFailed")}</StatusBlock>
            ) : loading ? (
              <StatusBlock kind="loading">{t("models.loading")}</StatusBlock>
            ) : models !== null && models.models.length === 0 ? (
              <Text>{t("models.empty")}</Text>
            ) : models !== null ? (
              <Box component="section" aria-label={t("models.table")}>
                {stacked ? (
                  // Below 62em each lock row is a card: its name, then every field the table has, and its actions.
                  <Stack component="ul" gap="sm" m={0} p={0} style={{ listStyle: "none" }}>
                    {models.models.map((row, index) => {
                      const nameId = `${cardId}-${index}`;
                      return (
                        <Paper key={row.filename} component="li" withBorder radius="md" p="sm" aria-labelledby={nameId} data-model-card>
                          <Stack gap="xs">
                            <Text id={nameId} fw={600} style={wrapAnywhere}>{row.filename}</Text>
                            <Box component="dl" m={0} style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr)", gap: "6px 12px", alignItems: "start" }}>
                              <Text component="dt" size="sm" fw={600}>{t("models.column.kind")}</Text>
                              <Text component="dd" size="sm" m={0} style={wrapWords}>{valueLabel(t, "kind", row.kind)}</Text>
                              <Text component="dt" size="sm" fw={600}>{t("models.column.state")}</Text>
                              <Box component="dd" m={0} style={{ minWidth: 0, ...wrapWords }}><ModelState row={row} /></Box>
                              <Text component="dt" size="sm" fw={600}>{t("models.column.size")}</Text>
                              <Text component="dd" size="sm" m={0}>{t("common.gibibytes", { size: formatGibibytes(row.size, locale) })}</Text>
                              <Text component="dt" size="sm" fw={600}>{t("models.column.licence")}</Text>
                              <Box component="dd" m={0} style={wrapWords}>{licence(row)}</Box>
                            </Box>
                            <Group gap="xs" wrap="wrap" align="flex-start" role="group" aria-label={t("models.column.actions")}>
                              {actions(row, true)}
                            </Group>
                          </Stack>
                        </Paper>
                      );
                    })}
                  </Stack>
                ) : (
                  // From 62em the table fits the drawer: its columns have set shares, so no cell, whatever it holds,
                  // widens it; a long name or a token of a licence that does not fit its column breaks instead.
                  <Table layout="fixed">
                    <Table.Thead>
                      <Table.Tr>
                        <Table.Th w="17%">{t("models.column.filename")}</Table.Th>
                        <Table.Th w="11%">{t("models.column.kind")}</Table.Th>
                        <Table.Th w="8%">{t("models.column.size")}</Table.Th>
                        <Table.Th w="20%">{t("models.column.licence")}</Table.Th>
                        <Table.Th w="20%">{t("models.column.state")}</Table.Th>
                        <Table.Th w="24%">{t("models.column.actions")}</Table.Th>
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {models.models.map((row) => (
                        <Table.Tr key={row.filename}>
                          <Table.Td><Text style={wrapAnywhere}>{row.filename}</Text></Table.Td>
                          <Table.Td style={wrapWords}>{valueLabel(t, "kind", row.kind)}</Table.Td>
                          <Table.Td style={wrapWords}>{t("common.gibibytes", { size: formatGibibytes(row.size, locale) })}</Table.Td>
                          <Table.Td style={wrapWords}>{licence(row)}</Table.Td>
                          <Table.Td style={wrapWords}><ModelState row={row} /></Table.Td>
                          <Table.Td>
                            <Stack gap="xs" align="flex-start">
                              {actions(row)}
                            </Stack>
                          </Table.Td>
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                )}
              </Box>
            ) : null}
            <Text size="sm">
              {t("models.hostFolder")}
            </Text>
          </Stack>
        </Drawer.Body>
      </Drawer.Content>
      <Modal opened={discardFilename !== null} onClose={() => setDiscardFilename(null)} centered transitionProps={{ duration: 0 }}
        title={t("models.discard.title")} closeButtonProps={{ "aria-label": t("common.close") }}>
        <Stack gap="md">
          <Text>{t("models.discard.body", { filename: discardFilename ?? "" })}</Text>
          <Group justify="flex-end">
            <Button variant="default" data-autofocus onClick={() => setDiscardFilename(null)}>{t("models.discard.keep")}</Button>
            <Button color="red" disabled={actionPending} onClick={() => {
              setDiscardFilename(null);
              void runAction(() => cancelModels(true, adminToken));
            }}>{t("models.cancelDiscard")}</Button>
          </Group>
        </Stack>
      </Modal>
    </Drawer.Root>
  );
}
