import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Job } from "../../api/client";
import { makeJob, makeJobImage } from "../../test-factories";
import { AppProviders } from "../../theme";
import GalleryImageViewer from "../viewer/GalleryImageViewer";
import { QueueRowDetails } from "../queue/QueueRowDetails";
import { CreateRequestsContext, useCreateRequests, type CreateRequests } from "./CreateRequestsContext";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

let root: Root | undefined;
let container: HTMLDivElement | undefined;

async function render(node: React.ReactNode) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => { root?.render(<AppProviders>{node}</AppProviders>); });
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

const button = (label: string) => Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(element => element.textContent === label || element.getAttribute("aria-label") === label);

function Probe({ overrides, seen }: { overrides?: CreateRequests; seen: (requests: CreateRequests) => void; tick?: number }) {
  seen(useCreateRequests(overrides));
  return null;
}

describe("CreateRequestsContext", () => {
  it("holds no request without a provider, so a control that needs one is not offered", async () => {
    let requests: CreateRequests | undefined;
    await render(<Probe seen={value => { requests = value; }} />);
    expect(Object.values(requests!).every(request => request === undefined)).toBe(true);
  });

  it("gives the provider's requests, and a request an override names wins over the one the provider holds, key by key", async () => {
    const provided: Required<CreateRequests> = {
      onReuse: vi.fn(), onRegenerate: vi.fn(), onGenerateVariations: vi.fn(), onUseSource: vi.fn(), onRetouch: vi.fn(), onDetailCreated: vi.fn(), onAddTags: vi.fn(),
    };
    const overriding = vi.fn();
    let requests: CreateRequests | undefined;
    await render(<CreateRequestsContext.Provider value={provided}><Probe overrides={{ onReuse: overriding }} seen={value => { requests = value; }} /></CreateRequestsContext.Provider>);
    expect(requests!.onReuse).toBe(overriding);
    expect(requests!.onRegenerate).toBe(provided.onRegenerate);
    expect(requests!.onGenerateVariations).toBe(provided.onGenerateVariations);
    expect(requests!.onUseSource).toBe(provided.onUseSource);
    expect(requests!.onRetouch).toBe(provided.onRetouch);
    expect(requests!.onDetailCreated).toBe(provided.onDetailCreated);
    expect(requests!.onAddTags).toBe(provided.onAddTags);
  });

  it("is one object for as long as neither the provider nor the overrides change", async () => {
    const provided: CreateRequests = { onReuse: vi.fn() };
    const seen: CreateRequests[] = [];
    const node = (tick: number) => <CreateRequestsContext.Provider value={provided}><Probe tick={tick} overrides={{}} seen={value => seen.push(value)} /></CreateRequestsContext.Provider>;
    await render(node(1));
    await act(async () => { root?.render(<AppProviders>{node(2)}</AppProviders>); });
    expect(seen.length).toBeGreaterThan(1);
    expect(new Set(seen).size).toBe(1);
  });
});

describe("the viewer's requests", () => {
  const job: Job = makeJob({ id: "gallery-job", images: [makeJobImage(0)] });
  function viewer() {
    return <GalleryImageViewer sessionId={1} entries={[{ jobId: job.id, imageIndex: 0, job }]} index={0} sourceView="all" albums={[]}
      onIndexChange={vi.fn()} onClose={vi.fn()} onChanged={vi.fn()} onTrash={async () => undefined} onRestore={async () => undefined} onDelete={async () => undefined} />;
  }

  it("reads Reuse settings, Use as source image and Retouch from the context", async () => {
    const requests = { onReuse: vi.fn(), onUseSource: vi.fn(), onRetouch: vi.fn() };
    await render(<CreateRequestsContext.Provider value={requests}>{viewer()}</CreateRequestsContext.Provider>);
    await act(async () => { button("Reuse settings")!.click(); });
    expect(requests.onReuse).toHaveBeenCalledWith(job);
    await act(async () => { button("Use as source image (image 1)")!.click(); });
    expect(requests.onUseSource).toHaveBeenCalledWith({ kind: "image", job_id: "gallery-job", index: 0 });
    await act(async () => { button("Retouch image 1")!.click(); });
    expect(requests.onRetouch).toHaveBeenCalledWith({ kind: "image", job_id: "gallery-job", index: 0 });
  });

  it("offers Regenerate only where a request is listened to, from the context or a prop", async () => {
    const regenerable = makeJob({ id: "gallery-job", images: [makeJobImage(0)], settings: { version: 2, prompt: "1girl", negative_prompt: "", style_tags: [], negative_tags: [], tag_groups: [], rating: null, characters: [] } });
    const entries = [{ jobId: regenerable.id, imageIndex: 0, job: regenerable }];
    const element = (props: { onRegenerate?: (job: Job) => void } = {}) => <GalleryImageViewer sessionId={1} entries={entries} index={0} sourceView="all" albums={[]}
      onIndexChange={vi.fn()} onClose={vi.fn()} onChanged={vi.fn()} onTrash={async () => undefined} onRestore={async () => undefined} onDelete={async () => undefined} {...props} />;
    await render(element());
    expect(button("Regenerate")).toBeUndefined();
    await act(async () => { root?.unmount(); });
    container?.remove();
    const onRegenerate = vi.fn();
    await render(<CreateRequestsContext.Provider value={{ onRegenerate }}>{element()}</CreateRequestsContext.Provider>);
    await act(async () => { button("Regenerate")!.click(); });
    expect(onRegenerate).toHaveBeenCalledWith(regenerable);
  });

  it("calls a prop of the same name in place of the context's request", async () => {
    const provided = { onReuse: vi.fn() };
    const own = vi.fn();
    await render(<CreateRequestsContext.Provider value={provided}><GalleryImageViewer sessionId={1} entries={[{ jobId: job.id, imageIndex: 0, job }]} index={0}
      sourceView="all" albums={[]} onIndexChange={vi.fn()} onClose={vi.fn()} onChanged={vi.fn()} onReuse={own}
      onTrash={async () => undefined} onRestore={async () => undefined} onDelete={async () => undefined} /></CreateRequestsContext.Provider>);
    await act(async () => { button("Reuse settings")!.click(); });
    expect(own).toHaveBeenCalledWith(job);
    expect(provided.onReuse).not.toHaveBeenCalled();
  });
});

describe("a queue row's requests", () => {
  const queued = makeJob({ id: "queued-1", state: "queued" });

  it("reads Reuse settings from the context and shows it only where something listens", async () => {
    await render(<QueueRowDetails job={queued} id="details" />);
    expect(button("Reuse settings")).toBeUndefined();
    await act(async () => { root?.unmount(); });
    container?.remove();
    const onReuse = vi.fn();
    await render(<CreateRequestsContext.Provider value={{ onReuse }}><QueueRowDetails job={queued} id="details" /></CreateRequestsContext.Provider>);
    await act(async () => { button("Reuse settings")!.click(); });
    expect(onReuse).toHaveBeenCalledWith(queued);
  });

  it("calls a prop in place of the context's request", async () => {
    const provided = vi.fn();
    const own = vi.fn();
    await render(<CreateRequestsContext.Provider value={{ onReuse: provided }}><QueueRowDetails job={queued} id="details" onReuse={own} /></CreateRequestsContext.Provider>);
    await act(async () => { button("Reuse settings")!.click(); });
    expect(own).toHaveBeenCalledWith(queued);
    expect(provided).not.toHaveBeenCalled();
  });
});
