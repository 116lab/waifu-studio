import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Box, Button, Group, Popover, Stack, Text } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { IconChevronDown, IconChevronUp, IconStack2 } from "@tabler/icons-react";
import type { Job } from "../../api/client";
import { useI18n, type Notice } from "../../i18n";
import { useCreateRequests } from "../jobs/CreateRequestsContext";
import { inputText } from "../jobs/inputText";
import type { GenerationQueueReport } from "./GenerationQueueContext";
import { QueueBatchActions, QueueBatchNotice, QueueSelectBox } from "./GenerationQueueBatch";
import { QueueRowDetails } from "./QueueRowDetails";
import { rowExcerpt } from "./rowExcerpt";
import { CLICK_SWALLOW_MS } from "./queuePopoverTiming";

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
  const excerpt = rowExcerpt(job);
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

const NO_FAILURES: readonly Notice[] = [];

export function QueueBadge({ queue }: { queue: GenerationQueueReport | null }) {
  const { t } = useI18n();
  const { onReuse } = useCreateRequests();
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
  // While the queue cannot be read, the badge says so, since the jobs it counts may not be all there are; the
  // popover is not opened for it, as a connection that comes and goes would open it on every failure.
  const unreadable = queue?.readFailure != null;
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
  // A cancel that failed says so in the popover, which the confirmation had closed and which a shut Create form cannot
  // stand in for, so a new failure opens it; focus then goes to its heading, as on any opening.
  // Told apart by the notice itself, so a line that goes when its job leaves does not open it again.
  const cancelFailures = queue?.cancelFailures ?? NO_FAILURES;
  const seenFailures = useRef<ReadonlySet<Notice>>(new Set());
  useEffect(() => {
    if (cancelFailures.some(failure => !seenFailures.current.has(failure))) setOpened(true);
    seenFailures.current = new Set(cancelFailures);
  }, [cancelFailures]);
  return (
    // While the batch confirmation is open over it, a click there is not a click outside: the popover
    // stays open, so the batch's result line shows in it and focus can come back to it.
    <Popover opened={opened} onChange={setOpened} onExitTransitionEnd={restoreBadgeFocusIfLost}
      position="bottom-end" width={360} shadow="md" trapFocus returnFocus={false} withArrow closeOnClickOutside={!batchConfirming}>
      <Popover.Target>
        <Button ref={badgeRef} size="sm" variant={count > 0 || unreadable ? "light" : "subtle"}
          color={unreadable ? "red" : count > 0 ? undefined : "gray"}
          leftSection={<IconStack2 size={18} aria-hidden="true" />}
          aria-label={unreadable ? t("queue.badge.unreadable") : count > 0 ? t("queue.badge.active", { count }) : t("queue.badge.idle")}
          data-testid="queue-badge" data-active={count > 0 || undefined} data-unreadable={unreadable || undefined}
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
          {count === 0 && !unreadable && <Text size="sm" c="dimmed">{t("queue.popover.empty")}</Text>}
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

