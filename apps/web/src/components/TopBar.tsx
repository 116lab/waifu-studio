import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import { ActionIcon, Box, Button, CloseButton, Group, Menu, Paper, Popover, Stack, Text, Title } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { IconChevronDown, IconChevronUp, IconDots, IconLanguage, IconPlus, IconStack2 } from "@tabler/icons-react";
import { LOCALES, useI18n } from "../i18n";
import { isLocale } from "../i18n/locale";
import { preloadModelsPanel, preloadReverseTagsDrawer, preloadSystemStatus } from "./lazySurfaces";
import type { GenerationQueueReport } from "./GenerationQueueContext";
import type { Job } from "../api/client";
import { QueueBatchActions, QueueBatchNotice, QueueSelectBox } from "./GenerationQueueBatch";
import { QueueRowDetails } from "./QueueRowDetails";
import { CLICK_SWALLOW_MS } from "./queuePopoverTiming";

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

function inputText(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

/** Restore the badge only when the exiting popover still owns focus or focus fell to the page. */
export function restoreQueueBadgeFocusIfLost(
  active: Element | null,
  popover: HTMLElement | null,
  badge: HTMLElement | null,
): void {
  if (active === document.body || (active instanceof Element && popover?.contains(active))) {
    badge?.focus({ preventScroll: true });
  }
}

/**
 * On a touch screen a tap outside the popover closes it, and the click that the same tap then sends
 * would land on whatever lies under the finger, a gallery tile opening its viewer. The click is
 * swallowed once: from the pointer's press outside the popover until its click, or until the gesture
 * ends without one: the pointer is cancelled, as when the finger scrolls instead, another press begins,
 * as after a tap on a control that cancels its touch, such as a slider, which sends no click, or a moment
 * after the pointer is released. A later tap is then never taken for the one that closed the popover.
 * Preventing the press (see the caller) keeps focus off what lies under the finger, so `swallowed` only
 * makes sure of focus where the popover left it, on the badge.
 */
function swallowNextClick(swallowed: () => void): void {
  const stop = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    forget();
    swallowed();
  };
  // A control that acts on a touch's start, as Mantine's slider does, would still react to the tap that closes
  // the popover: that touch start is stopped on its way, which leaves the browser's scrolling alone, as only a prevented
  // one stops that.
  const stopTouchStart = (event: Event) => {
    event.stopPropagation();
    document.removeEventListener("touchstart", stopTouchStart, true);
  };
  let timer: number | undefined;
  function forget() {
    document.removeEventListener("touchstart", stopTouchStart, true);
    document.removeEventListener("click", stop, true);
    document.removeEventListener("pointercancel", forget, true);
    document.removeEventListener("pointerdown", forget, true);
    document.removeEventListener("pointerup", release, true);
    window.clearTimeout(timer);
  }
  function release() {
    // The click follows the release at once; one that does not come is not waited for.
    timer = window.setTimeout(forget, CLICK_SWALLOW_MS);
  }
  document.addEventListener("click", stop, true);
  document.addEventListener("touchstart", stopTouchStart, true);
  document.addEventListener("pointercancel", forget, true);
  // Added while the press that arms this is being dispatched, so it hears the next one, not that one.
  document.addEventListener("pointerdown", forget, true);
  document.addEventListener("pointerup", release, true);
}

interface QueueRowProps {
  job: Job;
  selected: boolean;
  expanded: boolean;
  batchRunning: boolean;
  setSelected: GenerationQueueReport["setSelected"];
  onCancel: (jobId: string) => void;
  onToggle: (jobId: string) => void;
  onReuse?: (job: Job) => void;
}

/**
 * One job of the queue popover, which expands in place to the job's details. Memoised, so a poll that
 * changes a few jobs renders only their rows, and expanding a row renders that row and the one it closes.
 */
const QueueRow = memo(function QueueRow({ job, selected, expanded, batchRunning, setSelected, onCancel, onToggle, onReuse }: QueueRowProps) {
  const { t } = useI18n();
  const detailsId = useId();
  const prompt = inputText(job.inputs.prompt);
  const excerpt = prompt.length > 80 ? `${prompt.slice(0, 80)}…` : prompt;
  return (
    <Box component="li" className="studio-queue-popover__row" data-popover-row={job.id}>
      {/* The running row leaves the checkbox column empty, so the prompts line up. */}
      <span className="studio-queue-popover__select">
        <QueueSelectBox job={job} label={excerpt} selected={selected} disabled={batchRunning} setSelected={setSelected} />
      </span>
      <Stack gap={4} className="studio-queue-popover__body">
        <Text size="sm" className="studio-queue-popover__prompt" title={prompt}>{excerpt}</Text>
        <Text size="xs" c="dimmed" className="studio-queue-popover__state">
          {job.preset ?? t("queue.preset.none")} · {job.state === "running"
            ? t("queue.state.running") : t("queue.state.queued")}
        </Text>
        {/* Both buttons keep their labels whole on a line of their own; on a screen too narrow for the two, Cancel generation drops. */}
        <Group justify="space-between" gap="xs" wrap="wrap" className="studio-queue-popover__actions">
          <Button size="xs" variant="subtle" color="gray" aria-expanded={expanded} aria-controls={expanded ? detailsId : undefined}
            aria-label={t("queue.details.label", { prompt: excerpt === "" ? job.id : excerpt })}
            rightSection={expanded ? <IconChevronUp size={14} aria-hidden="true" /> : <IconChevronDown size={14} aria-hidden="true" />}
            onClick={() => onToggle(job.id)}>
            {t("queue.details.toggle")}
          </Button>
          <Button size="xs" color="red" variant="light" disabled={batchRunning} onClick={() => onCancel(job.id)}>
            {t("queue.cancel")}
          </Button>
        </Group>
        {expanded && <QueueRowDetails job={job} id={detailsId} onReuse={onReuse} />}
      </Stack>
    </Box>
  );
});

function QueueBadge({ queue, onReuse }: { queue: GenerationQueueReport | null; onReuse?: (job: Job) => void }) {
  const { t } = useI18n();
  const [opened, setOpened] = useState(false);
  // The one row that is expanded, by job id. It is not cleared when its job leaves the queue: ids are unique, so no
  // other row matches it, and closing the popover resets it.
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const titleId = useId();
  const badgeRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLParagraphElement>(null);
  // The control in the popover that last had focus. When it leaves with what it acted on, as Clear
  // selection does or a ticked job's checkbox when the job starts, focus would fall to the page,
  // outside the popover, where Escape no longer closes it; the heading takes it instead. Not while the
  // batch confirmation is open or its batch runs: focus belongs to that dialog, and the heading would
  // let Escape close the popover under it; GeneratePanel places focus when the confirmation closes.
  const focusedRef = useRef<HTMLElement | null>(null);
  const jobs = queue?.jobs ?? [];
  const count = jobs.length;
  const batchConfirming = queue?.batchConfirming ?? false;
  // A touch screen: no hover or a coarse primary pointer, the query the gallery tiles' controls use, so
  // the popover and the tiles agree on what a touch screen is.
  const touch = useMediaQuery("(hover: none), (pointer: coarse)", undefined, { getInitialValueInEffect: false });
  function restoreBadgeFocusIfLost() {
    restoreQueueBadgeFocusIfLost(
      document.activeElement,
      document.querySelector<HTMLElement>('[data-testid="queue-popover"]'),
      badgeRef.current,
    );
  }
  // Mantine hides the dropdown once its anchor has scrolled away, which would leave the popover open
  // with nothing to show; it closes with its anchor instead, and focus goes back to the badge as for any
  // close, which does not scroll the page.
  useEffect(() => {
    const badge = badgeRef.current;
    if (!opened || !touch || badge === null) return;
    const watch = new IntersectionObserver(entries => {
      if (entries.some(entry => !entry.isIntersecting)) setOpened(false);
    });
    watch.observe(badge);
    return () => watch.disconnect();
  }, [opened, touch]);
  // On a touch screen a press outside the popover closes it, its default is prevented and the click that
  // follows is swallowed, so the tap does nothing else: a press-driven control, a slider or a text field,
  // does not react, and with a mouse the click goes on to what it hits. Preventing the default of a pointer
  // press leaves touch scrolling to the browser, so a swipe or a wheel scrolls the page as it would without
  // the popover, and nothing covers it. The batch confirmation, open over the popover, is not outside it,
  // and while it is open a press elsewhere closes nothing.
  useEffect(() => {
    if (!opened || !touch || batchConfirming) return;
    const press = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || badgeRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('[data-testid="queue-popover"]') !== null) return;
      // A mouse is left its press and its click, which goes on to what it hits by design; selecting text is no tap.
      const byFinger = event.pointerType !== "mouse";
      if (byFinger) event.preventDefault();
      setOpened(false);
      if (byFinger) swallowNextClick(() => badgeRef.current?.focus({ preventScroll: true }));
    };
    document.addEventListener("pointerdown", press, true);
    return () => document.removeEventListener("pointerdown", press, true);
  }, [opened, touch, batchConfirming]);
  useEffect(() => {
    const last = focusedRef.current;
    if (!opened || batchConfirming || last === null || last.isConnected) return;
    focusedRef.current = null;
    const active = document.activeElement;
    if (active === null || active === document.body) titleRef.current?.focus();
  });
  // The confirmation returns focus to what had it when it opened; the row's button unmounts with the
  // popover, so focus goes to the badge first.
  const requestCancel = queue?.requestCancel;
  const cancelFromPopover = useCallback((jobId: string) => {
    badgeRef.current?.focus();
    setOpened(false);
    requestCancel?.(jobId);
  }, [requestCancel]);
  const toggleRow = useCallback((jobId: string) => setExpandedId((current) => current === jobId ? null : jobId), []);
  // Reuse settings only fills the form: the popover closes and the job stays in the queue. Focus is left
  // to wherever the form takes it, else back to the badge as for any close.
  const reuseFromPopover = useMemo(() => onReuse === undefined ? undefined : (job: Job) => {
    setOpened(false);
    onReuse(job);
  }, [onReuse]);
  useEffect(() => { if (!opened) setExpandedId(null); }, [opened]);
  return (
    // While the batch confirmation is open over it, a click there is not a click outside: the popover
    // stays open, so the batch's result line shows in it and focus can come back to it.
    <Popover opened={opened} onChange={setOpened} onExitTransitionEnd={restoreBadgeFocusIfLost}
      position="bottom-end" width={360} shadow="md" trapFocus returnFocus={false} withArrow closeOnClickOutside={!batchConfirming}>
      <Popover.Target>
        <Button ref={badgeRef} size="sm" variant={count > 0 ? "light" : "subtle"} color={count > 0 ? undefined : "gray"}
          leftSection={<IconStack2 size={18} aria-hidden="true" />}
          aria-label={count > 0 ? t("queue.badge.active", { count }) : t("queue.badge.idle")}
          data-testid="queue-badge" data-active={count > 0 || undefined}
          onClick={() => setOpened((current) => !current)}>
          {count}
        </Button>
      </Popover.Target>
      <Popover.Dropdown aria-labelledby={titleId} data-testid="queue-popover" className="studio-queue-popover"
        onFocus={(event) => { focusedRef.current = event.target; }}>
        {/* The heading, the batch controls and the result line stay in view while the list scrolls. */}
        <Box className="studio-queue-popover__head">
          {/* Opening focuses the heading, not the first destructive Cancel button. */}
          <Text ref={titleRef} fw={600} id={titleId} tabIndex={-1} data-autofocus className="studio-queue-popover__title">
            {t("queue.popover.title")}
          </Text>
          {count === 0 && <Text size="sm" c="dimmed">{t("queue.popover.empty")}</Text>}
          {queue !== null && (
            <>
              <QueueBatchActions queue={queue} fallback={() => [titleRef.current]} />
              <QueueBatchNotice queue={queue} className="studio-queue-popover__notice" />
            </>
          )}
        </Box>
        {count > 0 && queue !== null && (
          <Box component="ul" className="studio-queue-popover__list">
            {jobs.map((job) => (
              <QueueRow key={job.id} job={job} selected={queue.selectedIds.has(job.id)} expanded={job.id === expandedId}
                batchRunning={queue.batchRunning} setSelected={queue.setSelected} onCancel={cancelFromPopover}
                onToggle={toggleRow} onReuse={reuseFromPopover} />
            ))}
          </Box>
        )}
      </Popover.Dropdown>
    </Popover>
  );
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
