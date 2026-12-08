import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { appendLog, EMPTY_LOG, useLogReader, type JobLog } from "./jobs/jobLog";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

let root: Root | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
});

describe("job logs", () => {
  it("a reader takes every entry once, also entries added in one render, and only what it has not read", async () => {
    const read: string[][] = [];
    let report!: (ids: string[]) => void;
    function Reader({ log }: { log: JobLog<string> }) {
      useLogReader(log, entries => read.push(entries));
      return null;
    }
    function Writer() {
      const [log, setLog] = useState<JobLog<string>>(EMPTY_LOG);
      report = ids => setLog(current => appendLog(current, ids));
      return <Reader log={log} />;
    }
    root = createRoot(document.createElement("div"));
    await act(async () => root!.render(<Writer />));
    expect(read).toEqual([]);
    // Three reports that React renders together reach the reader in one read, none of them lost.
    await act(async () => { report(["a"]); report(["b", "c"]); report(["d"]); });
    await act(async () => { report(["e"]); });
    await act(async () => { report([]); });
    expect(read).toEqual([["a", "b", "c", "d"], ["e"]]);
  });

  it("a reader mounted after entries were added, as a gallery or a panel mounted again, reads only what comes after", async () => {
    const read: string[][] = [];
    function Reader({ log }: { log: JobLog<string> }) {
      useLogReader(log, entries => read.push(entries));
      return null;
    }
    const earlier = appendLog(appendLog(EMPTY_LOG, ["a", "b"]), ["c"]);
    root = createRoot(document.createElement("div"));
    await act(async () => root!.render(<Reader log={earlier} />));
    expect(read).toEqual([]);
    await act(async () => root!.render(<Reader log={appendLog(earlier, ["d"])} />));
    expect(read).toEqual([["d"]]);
  });

  it("keeps the latest thousand entries while counting every one", () => {
    let log: JobLog<number> = EMPTY_LOG;
    for (let start = 0; start < 1500; start += 100) log = appendLog(log, Array.from({ length: 100 }, (_, index) => start + index));
    expect(log.count).toBe(1500);
    expect(log.entries).toHaveLength(1000);
    expect(log.entries[0]).toBe(500);
    expect(appendLog(log, [])).toBe(log);
  });
});
