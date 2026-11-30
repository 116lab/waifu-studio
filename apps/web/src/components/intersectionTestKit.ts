/**
 * An IntersectionObserver for jsdom, which has none, that a test drives by hand. Every observer
 * created stays listed until it disconnects. `intersect(true)` puts every observed target in view and
 * tells each live observer; `intersect(false)` takes them out of view. While targets are in view, a
 * new `observe` reports the target as in view on the next microtask, as a real observer reports a
 * target's state when it starts observing; out of view it reports nothing, so a test that never
 * calls `intersect` sees no automatic load. `deliverSynchronously` makes `observe` report at once, inside
 * the call, the earliest a real observer's report could come; `probeDeliveries` runs a function just
 * before each report.
 */
type Listed = { callback: IntersectionObserverCallback; observer: TestIntersectionObserver; targets: Set<Element> };

const listed = new Set<Listed>();
let inView = false;
let synchronous = false;
let probe: ((target: Element, isIntersecting: boolean) => void) | null = null;

function deliver(record: Listed, targets: Element[], isIntersecting: boolean): void {
  for (const target of targets) probe?.(target, isIntersecting);
  record.callback(targets.map(target => entry(target, isIntersecting)), record.observer);
}

function entry(target: Element, isIntersecting: boolean): IntersectionObserverEntry {
  const rect = target.getBoundingClientRect();
  return {
    target, isIntersecting, intersectionRatio: isIntersecting ? 1 : 0, time: Date.now(),
    boundingClientRect: rect, intersectionRect: rect, rootBounds: null,
  };
}

export class TestIntersectionObserver implements IntersectionObserver {
  readonly root: Element | Document | null;
  readonly rootMargin: string;
  readonly scrollMargin: string;
  readonly thresholds: readonly number[];
  private readonly record: Listed;

  constructor(callback: IntersectionObserverCallback, options: IntersectionObserverInit = {}) {
    this.root = options.root ?? null;
    this.rootMargin = options.rootMargin ?? "0px";
    this.scrollMargin = options.scrollMargin ?? "0px";
    this.thresholds = [options.threshold ?? 0].flat();
    this.record = { callback, observer: this, targets: new Set() };
    listed.add(this.record);
  }

  observe(target: Element): void {
    this.record.targets.add(target);
    if (!inView) return;
    const report = () => {
      if (listed.has(this.record) && this.record.targets.has(target)) deliver(this.record, [target], true);
    };
    if (synchronous) report();
    else queueMicrotask(report);
  }

  unobserve(target: Element): void {
    this.record.targets.delete(target);
  }

  disconnect(): void {
    this.record.targets.clear();
    listed.delete(this.record);
  }

  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

/** Puts every observed target in or out of view and tells each observer still observing one. */
export function intersect(isIntersecting = true): void {
  inView = isIntersecting;
  for (const record of [...listed]) {
    if (!listed.has(record) || record.targets.size === 0) continue;
    deliver(record, [...record.targets], isIntersecting);
  }
}

/** The observers now observing a target, with the root and margin each was created with. */
export function observing(): { root: Element | Document | null; rootMargin: string; targets: Element[] }[] {
  return [...listed].filter(record => record.targets.size > 0)
    .map(({ observer, targets }) => ({ root: observer.root, rootMargin: observer.rootMargin, targets: [...targets] }));
}

/** Installs the test observer where the environment has none, and forgets every observer and the view state. */
export function resetIntersections(): void {
  listed.clear();
  inView = false;
  synchronous = false;
  probe = null;
  if (typeof globalThis.IntersectionObserver !== "function" || (globalThis.IntersectionObserver as unknown) === TestIntersectionObserver) {
    Object.defineProperty(globalThis, "IntersectionObserver", { configurable: true, writable: true, value: TestIntersectionObserver });
  }
}

/** Makes a new `observe` of a target in view report it at once, inside the call, instead of on the next microtask. */
export function deliverSynchronously(on = true): void {
  synchronous = on;
}

/** Runs `check` just before every report, with its target and whether it is in view. */
export function probeDeliveries(check: (target: Element, isIntersecting: boolean) => void): void {
  probe = check;
}
