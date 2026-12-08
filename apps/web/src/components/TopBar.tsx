import { useEffect, useRef, useState, type RefObject } from "react";
import { ActionIcon, Box, Button, CloseButton, Group, Menu, Paper, Text, Title } from "@mantine/core";
import { IconDots, IconLanguage, IconPlus } from "@tabler/icons-react";
import { LOCALES, useI18n } from "../i18n";
import { isLocale } from "../i18n/locale";
import { preloadModelsPanel, preloadReverseTagsDrawer, preloadSystemStatus } from "./lazySurfaces";
import type { Job } from "../api/client";
import type { GenerationQueueReport } from "./queue/GenerationQueueContext";
import { QueueBadge } from "./queue/QueueBadge";

interface TopBarProps {
  queue: GenerationQueueReport | null;
  compact: boolean;
  failureNotice: JobFailureNoticeState | null;
  onDismissFailureNotice?: () => void;
  onViewFailure?: (job: Job) => void;
  /** Fills the Create form with a queued or running job's settings, as the viewer's Reuse settings does. */
  onReuse?: (job: Job) => void;
  onOpenModels: (opener: HTMLElement) => void;
  onOpenSystem: (opener: HTMLElement) => void;
  onOpenReverseTags: (opener: HTMLElement) => void;
  /** From 64em, where the form is a panel beside the gallery, the bar holds the Create button, which opens the panel or moves to its prompt. */
  create?: { ref: RefObject<HTMLButtonElement | null>; onPress: () => void };
}

export interface JobFailureNoticeState {
  jobs: Job[];
  version: number;
}

/** How long a failure notice stays while neither hovered nor focused. */
export const JOB_FAILURE_NOTICE_MS = 8000;

const noop = () => undefined;

function JobFailureNoticeCard({ notice, onDismiss, onView, onPauseChange }: {
  notice: JobFailureNoticeState;
  onDismiss: () => void;
  onView: (job: Job) => void;
  onPauseChange: (paused: boolean) => void;
}) {
  const { t } = useI18n();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  useEffect(() => { onPauseChange(paused); }, [onPauseChange, paused]);
  const newest = notice.jobs.reduce((latest, job) =>
    Date.parse(job.created_at) >= Date.parse(latest.created_at) ? job : latest,
  );
  const message = t("queue.failureNotice", { count: notice.jobs.length });
  return (
    <Paper className="studio-job-failure-notice" style={{ display: "flex" }} data-testid="job-failure-notice"
      onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)} onBlurCapture={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}>
      <Text size="sm" title={message} className="studio-job-failure-notice__message">{message}</Text>
      <Group gap={2} wrap="nowrap" className="studio-job-failure-notice__actions">
        <Button size="compact-xs" variant="subtle" onClick={() => { onView(newest); onDismiss(); }}>{t("queue.viewFailure")}</Button>
        <CloseButton size="md" aria-label={t("common.close")} onClick={onDismiss} />
      </Group>
    </Paper>
  );
}

function JobFailureNotice({ notice, deferred, onDismiss, onView }: {
  notice: JobFailureNoticeState;
  deferred: boolean;
  onDismiss: () => void;
  onView: (job: Job) => void;
}) {
  const [paused, setPaused] = useState(false);
  const clock = useRef({ version: notice.version, remaining: JOB_FAILURE_NOTICE_MS });

  useEffect(() => {
    if (clock.current?.version !== notice.version) {
      clock.current = { version: notice.version, remaining: JOB_FAILURE_NOTICE_MS };
    }
    if (deferred) setPaused(false);
  }, [notice.version, deferred]);

  useEffect(() => {
    if (deferred || paused) return;
    const started = Date.now();
    const timer = window.setTimeout(onDismiss, clock.current.remaining);
    return () => {
      window.clearTimeout(timer);
      if (clock.current?.version === notice.version) {
        clock.current.remaining = Math.max(0, clock.current.remaining - (Date.now() - started));
      }
    };
  }, [notice.version, deferred, paused, onDismiss]);

  if (deferred || notice.jobs.length === 0) return null;
  return <JobFailureNoticeCard notice={notice} onDismiss={onDismiss} onView={onView} onPauseChange={setPaused} />;
}

function LanguageItems() {
  const { t, locale, setLocale } = useI18n();
  return (
    <Menu.RadioGroup value={locale} onChange={(value) => { if (isLocale(value)) setLocale(value); }}>
      {LOCALES.map((option) => (
        <Menu.RadioItem key={option} value={option} lang={option} closeMenuOnClick>
          {t(`language.${option}`)}
        </Menu.RadioItem>
      ))}
    </Menu.RadioGroup>
  );
}

export default function TopBar({ queue, compact, failureNotice, onDismissFailureNotice, onViewFailure, onReuse, onOpenModels, onOpenSystem, onOpenReverseTags, create }: TopBarProps) {
  const { t, locale } = useI18n();
  const language = t(`language.${locale}`);
  const moreButton = useRef<HTMLButtonElement>(null);
  const topBarRef = useRef<HTMLDivElement | null>(null);
  const [topBarVisible, setTopBarVisible] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  useEffect(() => {
    const updateVisibility = () => {
      const rect = topBarRef.current?.getBoundingClientRect();
      setTopBarVisible(rect !== undefined && rect.top >= 0 && rect.bottom <= window.innerHeight);
    };
    updateVisibility();
    window.addEventListener("scroll", updateVisibility, true);
    window.addEventListener("resize", updateVisibility);
    return () => {
      window.removeEventListener("scroll", updateVisibility, true);
      window.removeEventListener("resize", updateVisibility);
    };
  }, []);
  useEffect(() => {
    const updateModalState = () => {
      const modalIsOpen = Array.from(document.querySelectorAll<HTMLElement>('[aria-modal="true"]')).some(modal => {
        if (modal.hasAttribute("hidden") || modal.closest('[aria-hidden="true"]') !== null) return false;
        const style = getComputedStyle(modal);
        return style.display !== "none" && style.visibility !== "hidden";
      });
      setModalOpen(modalIsOpen);
    };
    updateModalState();
    const observer = new MutationObserver(updateModalState);
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ["aria-hidden", "aria-modal", "class", "hidden", "role", "style"],
      childList: true,
      subtree: true,
    });
    document.addEventListener("transitionend", updateModalState, true);
    document.addEventListener("animationend", updateModalState, true);
    return () => {
      observer.disconnect();
      document.removeEventListener("transitionend", updateModalState, true);
      document.removeEventListener("animationend", updateModalState, true);
    };
  }, []);
  const isNoticeDeferred = modalOpen || !topBarVisible;
  const failureNoticeVisible = failureNotice !== null && failureNotice.jobs.length > 0 && !isNoticeDeferred;
  const failureMessage = failureNoticeVisible
    ? t("queue.failureNotice", { count: failureNotice.jobs.length })
    : "";

  return (
    <Group ref={topBarRef} component="header" justify="space-between" wrap="nowrap" gap="sm"
      px={{ base: "md", md: "xl" }} className="studio-topbar"
      data-compact={compact || undefined} data-notice-visible={failureNoticeVisible || undefined}>
      <Box className="studio-topbar__brand">
        <Title order={1} className="studio-topbar__title">{t("topBar.title")}</Title>
      </Box>
      <Box className="studio-topbar__notice-slot">
        {failureNotice !== null && failureNotice.jobs.length > 0 && (
          <JobFailureNotice key={failureNotice.version} notice={failureNotice} deferred={isNoticeDeferred}
            onDismiss={onDismissFailureNotice ?? noop} onView={onViewFailure ?? noop} />
        )}
      </Box>
      <Box className="studio-topbar__announcer" role="status" aria-live="polite" aria-atomic="true"
        data-testid="job-failure-announcer">{failureMessage}</Box>
      <Group gap="xs" wrap="nowrap" className="studio-topbar__actions">
        {create !== undefined && (
          <Button ref={create.ref} size="sm" leftSection={<IconPlus size={18} aria-hidden="true" />}
            data-testid="open-create-panel" onClick={create.onPress}>
            {t("layout.create")}
          </Button>
        )}
        <QueueBadge queue={queue} onReuse={onReuse} />
        {compact ? (
          <Menu position="bottom-end" width={200}>
            <Menu.Target>
              <ActionIcon ref={moreButton} variant="subtle" color="gray" size={36} aria-label={t("topBar.more")}>
                <IconDots size={20} aria-hidden="true" />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item onMouseEnter={preloadReverseTagsDrawer} onFocus={preloadReverseTagsDrawer} onClick={() => { if (moreButton.current) onOpenReverseTags(moreButton.current); }}>{t("topBar.reverseTags")}</Menu.Item>
              <Menu.Item onMouseEnter={preloadModelsPanel} onFocus={preloadModelsPanel} onClick={() => { if (moreButton.current) onOpenModels(moreButton.current); }}>{t("topBar.models")}</Menu.Item>
              <Menu.Item onMouseEnter={preloadSystemStatus} onFocus={preloadSystemStatus} onClick={() => { if (moreButton.current) onOpenSystem(moreButton.current); }}>{t("topBar.system")}</Menu.Item>
              <Menu.Divider />
              <Menu.Label>{t("topBar.languageGroup")}</Menu.Label>
              <LanguageItems />
            </Menu.Dropdown>
          </Menu>
        ) : (
          <>
            <Menu position="bottom-end">
              <Menu.Target>
                <Button size="sm" variant="subtle" color="gray"
                  leftSection={<IconLanguage size={18} aria-hidden="true" />}
                  aria-label={t("topBar.language", { language })}>
                  {language}
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <LanguageItems />
              </Menu.Dropdown>
            </Menu>
            <Button size="sm" variant="light" data-testid="open-reverse-tags" onMouseEnter={preloadReverseTagsDrawer} onFocus={preloadReverseTagsDrawer} onClick={(event) => onOpenReverseTags(event.currentTarget)}>{t("topBar.reverseTags")}</Button>
            <Button size="sm" variant="light" data-testid="open-models" onMouseEnter={preloadModelsPanel} onFocus={preloadModelsPanel} onClick={(event) => onOpenModels(event.currentTarget)}>{t("topBar.models")}</Button>
            <Button size="sm" variant="light" data-testid="open-system" onMouseEnter={preloadSystemStatus} onFocus={preloadSystemStatus} onClick={(event) => onOpenSystem(event.currentTarget)}>{t("topBar.system")}</Button>
          </>
        )}
      </Group>
    </Group>
  );
}
