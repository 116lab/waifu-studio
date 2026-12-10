import { useCallback, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { Job, Preset } from "./api/client";
import GeneratePanel from "./components/GeneratePanel";
import type { FiledImage } from "./components/jobs/FiledImage";
import GalleryArea from "./components/gallery/GalleryArea";
import Layout from "./components/shell/Layout";
import { QueueProvider } from "./components/queue/QueueProvider";
import { RetouchOfferedContext } from "./components/CreateDrawerContext";
import { CreateRequestsContext, type CreateRequests, type TagsToAdd } from "./components/jobs/CreateRequestsContext";
import { appendLog, EMPTY_LOG, type JobLog } from "./components/jobs/jobLog";
import type { ImageSourceReference } from "./components/generate/SourceImageField";

/** Clear a one-shot request only if the form is still consuming that same request. */
export function clearConsumedRequest<T>(setRequest: Dispatch<SetStateAction<T | null>>, consumed: T): void {
  setRequest((current) => current === consumed ? null : current);
}

/** `initialView` is the view the gallery opens on; the app itself always opens on its home, Favorites. */
export default function App({ initialView }: { initialView?: "favorites" | "all" } = {}) {
  // Settled jobs and the images the panel files on settling reach the gallery as logs, which it
  // merges in place; no settle reloads the gallery.
  const [settledJobs, setSettledJobs] = useState<JobLog<Job>>(EMPTY_LOG);
  const [failureNotice, setFailureNotice] = useState<{ jobs: Job[]; version: number } | null>(null);
  const [failureJobToView, setFailureJobToView] = useState<Job | null>(null);
  const failureNoticeVersion = useRef(0);
  const [filedImages, setFiledImages] = useState<JobLog<FiledImage>>(EMPTY_LOG);
  const [reuseJob, setReuseJob] = useState<Job | null>(null);
  const [regenerateJob, setRegenerateJob] = useState<Job | null>(null);
  const [variationsJob, setVariationsJob] = useState<Job | null>(null);
  const [sourceSelection, setSourceSelection] = useState<ImageSourceReference | null>(null);
  const [retouchSelection, setRetouchSelection] = useState<ImageSourceReference | null>(null);
  const [addTags, setAddTags] = useState<TagsToAdd | null>(null);
  // The presets as the panel last read them, and the newest job the viewer's Detail form created.
  const [presets, setPresets] = useState<Preset[] | null>(null);
  const [detailJob, setDetailJob] = useState<Job | null>(null);
  // Whether the form's selected preset can retouch, which the viewer's Retouch reads from a context.
  const [retouchOffered, setRetouchOffered] = useState(true);
  const [deletedJobIds, setDeletedJobIds] = useState<JobLog<string>>(EMPTY_LOG);
  const onJobsDeleted = useCallback((ids: string[]) => setDeletedJobIds(log => appendLog(log, ids)), []);
  const consumeReuse = useCallback((consumed: Job) => clearConsumedRequest(setReuseJob, consumed), []);
  const consumeRegenerate = useCallback((consumed: Job) => clearConsumedRequest(setRegenerateJob, consumed), []);
  const consumeVariations = useCallback((consumed: Job) => clearConsumedRequest(setVariationsJob, consumed), []);
  const consumeSource = useCallback((consumed: ImageSourceReference) => clearConsumedRequest(setSourceSelection, consumed), []);
  const consumeRetouch = useCallback((consumed: ImageSourceReference) => clearConsumedRequest(setRetouchSelection, consumed), []);
  const consumeDetailJob = useCallback((consumed: Job) => clearConsumedRequest(setDetailJob, consumed), []);
  const consumeAddTags = useCallback((consumed: TagsToAdd) => clearConsumedRequest(setAddTags, consumed), []);
  const onJobSettled = useCallback((job: Job) => {
    setSettledJobs(log => appendLog(log, [job]));
    if (job.state !== "failed" && job.state !== "lost") return;
    const version = ++failureNoticeVersion.current;
    setFailureNotice(current => ({ jobs: [...(current?.jobs ?? []), job], version }));
  }, []);
  // Reuse settings, from the viewer and from a job of the queue popover: a new object each time, so reusing the
  // same job again reapplies its settings.
  const reuseSettings = useCallback((job: Job) => setReuseJob({ ...job }), []);
  // What the viewer, the gallery's tile menus and the queue popover's rows ask of the form, which they read from a context: the
  // setters here are the one-shot requests the form consumes and clears (`consume*` above).
  const createRequests = useMemo<CreateRequests>(() => ({
    onReuse: reuseSettings,
    onRegenerate: (job) => setRegenerateJob({ ...job }),
    onGenerateVariations: (job) => setVariationsJob({ ...job }),
    onUseSource: setSourceSelection,
    onRetouch: setRetouchSelection,
    onDetailCreated: setDetailJob,
    // A new object each time, so adding the same tags twice is two requests.
    onAddTags: (request) => setAddTags({ ...request }),
  }), [reuseSettings]);
  const onViewFailure = useCallback((job: Job) => setFailureJobToView(job), []);
  const onFailureJobViewed = useCallback(() => setFailureJobToView(null), []);
  const dismissFailureNotice = useCallback(() => setFailureNotice(null), []);

  // Jobs the queue cancelled and deleted, as a log too, so cancellations in one render all reach the gallery.
  const [queueDeletedJobIds, setQueueDeletedJobIds] = useState<JobLog<string>>(EMPTY_LOG);

  return (
    <RetouchOfferedContext.Provider value={retouchOffered}>
      <CreateRequestsContext.Provider value={createRequests}>
        <QueueProvider
          onJobDeleted={(id) => setQueueDeletedJobIds(log => appendLog(log, [id]))}
          onJobSettled={onJobSettled}
          onImageFiled={(image) => setFiledImages(log => appendLog(log, [image]))}
          deletedJobIds={deletedJobIds}
          receivedJob={detailJob}
          onReceivedJobConsumed={consumeDetailJob}
        >
          <Layout
            failureNotice={failureNotice}
            onDismissFailureNotice={dismissFailureNotice}
            onViewFailure={onViewFailure}
            gallery={
              <GalleryArea
                settledJobs={settledJobs}
                filedImages={filedImages}
                queueDeletedJobIds={queueDeletedJobIds}
                presets={presets}
                onJobsDeleted={onJobsDeleted}
                initialView={initialView}
                failureJobToView={failureJobToView}
                onFailureJobViewed={onFailureJobViewed}
              />
            }
          >
            <GeneratePanel
              reuse={reuseJob}
              onReuseConsumed={consumeReuse}
              regenerate={regenerateJob}
              onRegenerateConsumed={consumeRegenerate}
              variations={variationsJob}
              onVariationsConsumed={consumeVariations}
              useSource={sourceSelection}
              onUseSourceConsumed={consumeSource}
              retouchFromViewer={retouchSelection}
              onRetouchFromViewerConsumed={consumeRetouch}
              addTags={addTags}
              onAddTagsConsumed={consumeAddTags}
              onPresetsLoaded={setPresets}
              onRetouchOffered={setRetouchOffered}
            />
          </Layout>
        </QueueProvider>
      </CreateRequestsContext.Provider>
    </RetouchOfferedContext.Provider>
  );
}
