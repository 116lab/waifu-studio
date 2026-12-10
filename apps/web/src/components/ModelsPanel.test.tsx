import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelRow, ModelsListResponse } from "../api/client";
import { AppProviders } from "../theme";
import Layout from "./shell/Layout";
import ModelsPanel from "./tools/ModelsPanel";

type FetchMock = typeof fetch;
type Handler = (input: string, init?: RequestInit) => Promise<Response>;

const apiBase = `${window.location.origin}/api`;
const token = "test-admin-token-with-at-least-24-characters";

function model(overrides: Partial<ModelRow> = {}): ModelRow {
  return {
    filename: "style-model.safetensors",
    kind: "checkpoint",
    size: 8 * 1024 ** 3,
    license: "OpenRAIL++",
    source_url: "https://models.example.test/style-preset",
    needed: true,
    needs_token: false,
    downloadable: true,
    state: "missing",
    bytes_done: null,
    total: null,
    reason: null,
    ...overrides,
  };
}

function listing(
  models: ModelRow[] = [model()],
  helper: ModelsListResponse["helper"] = "reachable",
  busy: boolean | null = false,
): ModelsListResponse {
  return { helper, busy, models };
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let fetchMock: ReturnType<typeof vi.fn<FetchMock>>;

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

async function mountPage(handler: Handler = async () => jsonResponse(listing())) {
  vi.stubEnv("VITE_API_BASE", apiBase);
  fetchMock = vi.fn<FetchMock>((input, init) => handler(String(input), init));
  vi.stubGlobal("fetch", fetchMock);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <AppProviders>
        <Layout gallery={<div>Gallery</div>}>
          <div>Generation panel</div>
        </Layout>
      </AppProviders>,
    );
  });
  return container;
}

function buttonName(button: HTMLButtonElement): string {
  return button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "";
}

function buttonByName(name: string, scope: ParentNode = document.body): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll<HTMLButtonElement>("button"))
    .find((button) => buttonName(button) === name);
  if (found === undefined) throw new Error(`Expected button named ${name}`);
  return found;
}

function maybeButton(name: string, scope: ParentNode = document.body): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll<HTMLButtonElement>("button"))
    .find((button) => buttonName(button) === name);
}

function dialog(): HTMLElement {
  const found = document.body.querySelector<HTMLElement>('[data-testid="models-drawer"]');
  if (found === null) throw new Error("Expected the Models drawer");
  return found;
}

function discardDialog(): HTMLElement | null {
  return Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]'))
    .find((found) => found.textContent?.includes("Delete the downloaded part?") === true && found.getAttribute("data-testid") !== "models-drawer") ?? null;
}

function modelGets() {
  return fetchMock.mock.calls.filter(([input, init]) =>
    String(input).endsWith("/api/models") && (init?.method ?? "GET") === "GET",
  );
}

async function clickButton(name: string, scope: ParentNode = document.body) {
  await act(async () => buttonByName(name, scope).click());
}

async function waitForText(text: string) {
  await act(async () => {
    await vi.waitFor(() => expect(document.body.textContent).toContain(text));
  });
}

async function waitForAlertText(text: string) {
  await act(async () => {
    await vi.waitFor(() => expect(
      Array.from(dialog().querySelectorAll('[role="alert"]'))
        .some((alert) => alert.textContent?.includes(text)),
    ).toBe(true));
  });
}

async function setToken(value: string) {
  const input = dialog().querySelector<HTMLInputElement>('input[type="password"]');
  if (input === null) throw new Error("Expected the admin token password input");
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function unmountPage() {
  if (root !== undefined) {
    await act(async () => root?.unmount());
  }
  root = undefined;
  container?.remove();
  container = undefined;
}

async function expectUnavailableHelper(
  helper: ModelsListResponse["helper"],
  guidance: string,
) {
  const rows = [
    model({ filename: "one.safetensors", state: "unknown" }),
    model({ filename: "two.safetensors", state: "unknown", kind: "lora" }),
  ];
  await mountPage(async () => jsonResponse(listing(rows, helper, null)));
  await clickButton("Models");
  await waitForText("one.safetensors");
  expect(dialog().textContent).toContain("two.safetensors");
  expect(dialog().textContent).toContain("unknown");
  expect(dialog().textContent).toContain(guidance);
  if (helper === "unreachable") {
    expect(dialog().textContent).toContain("The download helper is not running.");
    expect(dialog().textContent).toContain("The helper stops itself after its idle time (30 minutes by default).");
    expect(buttonByName(`Copy ${guidance}`, dialog())).not.toBeNull();
  }
  if (helper === "stale") {
    const staleTitle = "The helper and the api read different model locks.";
    expect(dialog().textContent).toContain(staleTitle);
    expect(dialog().textContent).toContain("After changing the repository model lock, rebuild and restart the helper:");
    expect(dialog().textContent).toContain("After changing local/models.lock.yaml, restart the api:");
    expect(dialog().textContent).toContain("Restart the helper too if its lock is older.");
    const staleAlert = Array.from(dialog().querySelectorAll<HTMLElement>('[role="alert"]'))
      .find((alert) => alert.textContent?.includes(staleTitle));
    if (staleAlert === undefined) throw new Error("Expected the stale helper alert");
    const commands = Array.from(staleAlert.querySelectorAll<HTMLButtonElement>("button"))
      .map(buttonName)
      .filter((name) => name.startsWith("Copy "));
    expect(commands).toEqual([
      `Copy ${guidance}`,
      "Copy docker compose restart api",
    ]);
  }
  if (helper === "rejected") {
    expect(dialog().textContent).toContain(guidance);
  }
  expect(maybeButton("Download one.safetensors", dialog())?.disabled).toBe(true);
  expect(maybeButton("Verify one.safetensors", dialog())?.disabled).toBe(true);
}

afterEach(async () => {
  await unmountPage();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Models panel", () => {
  it("opens as a right drawer and explains an empty locked-model list", async () => {
    await mountPage(async () => jsonResponse(listing([], "unreachable", false)));
    await clickButton("Models");
    await waitForText("No models are locked. See docs/adding-models.md.");
    expect(document.body.querySelector(".mantine-Drawer-content")).not.toBeNull();
    expect(document.body.querySelector(".mantine-Modal-content")).toBeNull();
    expect(dialog().style.getPropertyValue("--drawer-justify")).toBe("flex-end");
    expect(dialog().textContent).toContain("The download helper is not running.");
    expect(dialog().textContent).toContain("No models are locked. See docs/adding-models.md.");
  });

  it("fetches only after opening and Refresh refetches while disabled during loading", async () => {
    const pending = deferred<Response>();
    let reads = 0;
    await mountPage(() => {
      reads += 1;
      return reads === 1 ? pending.promise : Promise.resolve(jsonResponse(listing()));
    });
    expect(modelGets()).toHaveLength(0);

    await clickButton("Models");
    expect(modelGets()).toHaveLength(1);
    expect(buttonByName("Copy openssl rand -hex 24", dialog())).not.toBeNull();
    expect(buttonByName("Refresh", dialog()).disabled).toBe(true);
    await act(async () => buttonByName("Refresh", dialog()).click());
    expect(modelGets()).toHaveLength(1);

    await act(async () => pending.resolve(jsonResponse(listing())));
    await waitForText("style-model.safetensors");
    expect(buttonByName("Refresh", dialog()).disabled).toBe(false);
    await clickButton("Refresh", dialog());
    await waitForText("style-model.safetensors");
    expect(modelGets()).toHaveLength(2);
  });

  it("polls at two seconds only during work and stops when the last download ends", async () => {
    vi.useFakeTimers();
    const replies = [
      listing([model({ state: "downloading", bytes_done: 1, total: 100 })]),
      listing([model({ state: "downloading", bytes_done: 2, total: 100 })]),
      listing([model({ state: "present" })]),
    ];
    await mountPage(async () => jsonResponse(replies.shift() ?? listing([model({ state: "present" })])));
    await clickButton("Models");
    expect(modelGets()).toHaveLength(1);
    await act(async () => vi.advanceTimersByTimeAsync(1999));
    expect(modelGets()).toHaveLength(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(modelGets()).toHaveLength(2);
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(modelGets()).toHaveLength(3);
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(modelGets()).toHaveLength(3);
  });

  it("keeps the table, Cancel controls and focus mounted during a poll", async () => {
    vi.useFakeTimers();
    const pending = deferred<Response>();
    let reads = 0;
    await mountPage(() => {
      reads += 1;
      return reads === 1
        ? Promise.resolve(jsonResponse(listing([
          model({ filename: "active.safetensors", state: "downloading", bytes_done: 1, total: 4 * 1024 ** 3 }),
        ])))
        : pending.promise;
    });
    await clickButton("Models");
    await waitForText("active.safetensors");
    await setToken(token);

    const row = dialog().querySelector("tbody tr");
    const keepButton = buttonByName("Cancel (keep partial) active.safetensors", dialog());
    const cancelButtons = Array.from(dialog().querySelectorAll<HTMLButtonElement>("button"))
      .filter((button) => buttonName(button).startsWith("Cancel"));
    keepButton.focus();
    expect(document.activeElement).toBe(keepButton);

    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(modelGets()).toHaveLength(2);
    expect(dialog().querySelector("tbody tr")).toBe(row);
    expect(Array.from(dialog().querySelectorAll<HTMLButtonElement>("button"))
      .filter((button) => buttonName(button).startsWith("Cancel"))).toEqual(cancelButtons);
    expect(dialog().textContent).not.toContain("Reading models…");
    expect(document.activeElement).toBe(keepButton);

    await act(async () => pending.resolve(jsonResponse(listing([
      model({ filename: "active.safetensors", state: "downloading", bytes_done: 2 * 1024 ** 3, total: 4 * 1024 ** 3 }),
    ]))));
    await waitForText("2.0 of 4.0 GiB");
    expect(dialog().querySelector("tbody tr")).toBe(row);
  });

  it("skips poll ticks until the pending response is used", async () => {
    vi.useFakeTimers();
    const pending = deferred<Response>();
    let reads = 0;
    await mountPage(() => {
      reads += 1;
      return reads === 1
        ? Promise.resolve(jsonResponse(listing([
          model({ state: "downloading", bytes_done: 1, total: 100 }),
        ])))
        : pending.promise;
    });
    await clickButton("Models");
    await waitForText("style-model.safetensors");

    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(modelGets()).toHaveLength(2);
    await act(async () => vi.advanceTimersByTimeAsync(6000));
    expect(modelGets()).toHaveLength(2);

    await act(async () => pending.resolve(jsonResponse(listing([model({ state: "present" })]))));
    await waitForText("present");
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(modelGets()).toHaveLength(2);
  });

  it("keeps last good rows after one failed poll and clears the notice on success", async () => {
    vi.useFakeTimers();
    let reads = 0;
    await mountPage(async () => {
      reads += 1;
      if (reads === 2) return jsonResponse({}, 503);
      return jsonResponse(listing([
        model({ state: reads === 3 ? "present" : "downloading", bytes_done: 1, total: 100 }),
      ]));
    });
    await clickButton("Models");
    await waitForText("style-model.safetensors");

    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(modelGets()).toHaveLength(2);
    expect(dialog().querySelector("tbody tr")).not.toBeNull();
    expect(dialog().textContent).toContain("Could not refresh; showing the last known state.");
    expect(dialog().textContent).toContain("downloading");

    await act(async () => vi.advanceTimersByTimeAsync(2000));
    await waitForText("present");
    expect(dialog().textContent).not.toContain("Could not refresh; showing the last known state.");
  });

  it("keeps last good rows after two failures and resets the count after success", async () => {
    vi.useFakeTimers();
    let reads = 0;
    await mountPage(async () => {
      reads += 1;
      if (reads === 2 || reads === 3 || reads === 5 || reads === 6) {
        return jsonResponse({}, 503);
      }
      return jsonResponse(listing([
        model({ state: "downloading", bytes_done: reads, total: 100 }),
      ]));
    });
    await clickButton("Models");
    await waitForText("style-model.safetensors");

    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(modelGets()).toHaveLength(3);
    expect(dialog().querySelector("tbody tr")).not.toBeNull();
    expect(dialog().textContent).toContain("Could not refresh; showing the last known state.");

    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(modelGets()).toHaveLength(4);
    expect(dialog().textContent).not.toContain("Could not refresh; showing the last known state.");

    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(modelGets()).toHaveLength(6);
    expect(dialog().querySelector("tbody tr")).not.toBeNull();
    expect(dialog().textContent).toContain("Could not refresh; showing the last known state.");
  });

  it("offers Retry beside a failed first load and shows the list once it answers", async () => {
    let reads = 0;
    await mountPage(async () => {
      reads += 1;
      return reads === 1 ? jsonResponse({}, 503) : jsonResponse(listing([model()]));
    });
    await clickButton("Models");
    await waitForAlertText("Unable to read the model list.");
    const alert = dialog().querySelector('[role="alert"]');
    // The alert holds the message only; Retry stands beside it.
    expect(alert?.textContent).toBe("Unable to read the model list.");
    await clickButton("Retry", dialog());
    await waitForText("style-model.safetensors");
    expect(modelGets()).toHaveLength(2);
    expect(dialog().textContent).not.toContain("Unable to read the model list.");
  });

  it("keeps focus on Retry while it asks again, ignores a second press, and keeps it when the load fails again", async () => {
    const second = deferred<Response>();
    let reads = 0;
    await mountPage(() => {
      reads += 1;
      return reads === 2 ? second.promise : Promise.resolve(jsonResponse({}, 503));
    });
    await clickButton("Models");
    await waitForAlertText("Unable to read the model list.");
    const retry = buttonByName("Retry", dialog());
    await act(async () => retry.focus());
    await act(async () => retry.click());
    expect(modelGets()).toHaveLength(2);
    // The error stays, with Retry as the same button, busy and still focused.
    expect(buttonByName("Retry", dialog())).toBe(retry);
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(retry.disabled).toBe(false);
    expect(document.activeElement).toBe(retry);
    await act(async () => retry.click());
    expect(modelGets()).toHaveLength(2);

    await act(async () => second.resolve(jsonResponse({}, 503)));
    await waitForAlertText("Unable to read the model list.");
    expect(buttonByName("Retry", dialog())).toBe(retry);
    expect(retry.getAttribute("aria-disabled")).toBeNull();
    expect(document.activeElement).toBe(retry);
  });

  it("stops after three consecutive poll failures and Refresh restarts polling", async () => {
    vi.useFakeTimers();
    let reads = 0;
    await mountPage(async () => {
      reads += 1;
      if (reads > 1 && reads < 5) return jsonResponse({}, 503);
      return jsonResponse(listing([
        model({ state: "downloading", bytes_done: reads, total: 100 }),
      ]));
    });
    await clickButton("Models");
    await waitForText("style-model.safetensors");

    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(dialog().querySelector("tbody tr")).not.toBeNull();
    expect(dialog().textContent).toContain("Could not refresh; showing the last known state.");
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(modelGets()).toHaveLength(4);
    expect(dialog().querySelector("tbody tr")).toBeNull();
    expect(dialog().textContent).toContain("Unable to read the model list.");

    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(modelGets()).toHaveLength(4);
    await clickButton("Refresh", dialog());
    await waitForText("style-model.safetensors");
    expect(modelGets()).toHaveLength(5);
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(modelGets()).toHaveLength(6);
  });

  it("polls while the helper is busy even when no row says downloading", async () => {
    vi.useFakeTimers();
    let reads = 0;
    await mountPage(async () => {
      reads += 1;
      return jsonResponse(reads === 1
        ? listing([model({ state: "missing" })], "reachable", true)
        : listing([model({ state: "missing" })], "reachable", false));
    });
    await clickButton("Models");
    expect(modelGets()).toHaveLength(1);
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(modelGets()).toHaveLength(2);
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(modelGets()).toHaveLength(2);
  });

  it("polling stops on close and on unmount", async () => {
    vi.useFakeTimers();
    await mountPage(async () => jsonResponse(listing([
      model({ state: "downloading", bytes_done: 1, total: 100 }),
    ])));
    await clickButton("Models");
    expect(modelGets()).toHaveLength(1);
    await clickButton("Close", dialog());
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(modelGets()).toHaveLength(1);

    await clickButton("Models");
    expect(modelGets()).toHaveLength(2);
    await unmountPage();
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(modelGets()).toHaveLength(2);
  });

  it("ignores an older response that resolves after a newer open request", async () => {
    const older = deferred<Response>();
    let reads = 0;
    await mountPage(() => {
      reads += 1;
      return reads === 1
        ? older.promise
        : Promise.resolve(jsonResponse(listing([model({ filename: "newer-model.safetensors" })])));
    });
    await clickButton("Models");
    await clickButton("Close", dialog());
    await clickButton("Models");
    await waitForText("newer-model.safetensors");
    await act(async () => older.resolve(jsonResponse(listing([model({ filename: "older-model.safetensors" })]))));
    expect(dialog().textContent).toContain("newer-model.safetensors");
    expect(dialog().textContent).not.toContain("older-model.safetensors");
  });

  it("lists every locked model with unknown state and guidance when helper is unreachable", async () => {
    await expectUnavailableHelper("unreachable", "docker compose --profile models up -d models-helper");
  });

  it("lists every locked model with unknown state and guidance when helper is stale", async () => {
    await expectUnavailableHelper("stale", "docker compose --profile models up -d --build models-helper");
  });

  it("lists every locked model with unknown state and guidance when helper is rejected", async () => {
    await expectUnavailableHelper("rejected", "The helper rejected the admin token the api uses. Check WAIFU_ADMIN_TOKEN in .env and restart both.");
  });

  it("shows row states, progress, needed badge, failure reason and token-source hint", async () => {
    const rows = [
      model({ filename: "missing.safetensors", state: "missing", needed: true }),
      model({ filename: "partial.safetensors", state: "partial" }),
      model({ filename: "downloading.safetensors", state: "downloading", bytes_done: 3 * 1024 ** 3, total: 8 * 1024 ** 3 }),
      model({ filename: "present.safetensors", state: "present" }),
      model({ filename: "verified.safetensors", state: "verified" }),
      model({ filename: "unverified.safetensors", state: "unverified" }),
      model({ filename: "failed.safetensors", state: "failed", reason: "sha256_mismatch" }),
      model({ filename: "wrong-size.safetensors", state: "wrong_size" }),
      model({ filename: "unknown.safetensors", state: "unknown" }),
      model({ filename: "token.safetensors", needs_token: true }),
    ];
    await mountPage(async () => jsonResponse(listing(rows)));
    await clickButton("Models");
    await waitForText("missing.safetensors");
    expect(dialog().querySelectorAll("tbody tr")).toHaveLength(rows.length);
    for (const state of ["missing", "partial", "downloading", "present", "verified", "unverified", "failed", "wrong_size", "unknown"]) {
      expect(dialog().textContent).toContain(state);
    }
    expect(dialog().textContent).toContain("3.0 of 8.0 GiB");
    expect(dialog().textContent).toContain("needed");
    expect(dialog().textContent).toContain("The downloaded file failed its SHA-256 check.");
    expect(dialog().textContent).toContain("Needs a download token on the helper (WAIFU_MODELS_DOWNLOAD_TOKEN)");
  });

  it("renders verification and download progress with operation-specific cancellation", async () => {
    const verifyFilename = "verify.safetensors";
    const downloadFilename = "download.safetensors";
    const rows = [
      model({
        filename: verifyFilename,
        state: "downloading",
        operation: "verify",
        bytes_done: 4,
        total: 10,
      }),
      model({
        filename: downloadFilename,
        state: "downloading",
        operation: "download",
        bytes_done: 3,
        total: 10,
      }),
    ];
    await mountPage(async (_input, init) => init?.method === "POST"
      ? jsonResponse({ cancelled: true })
      : jsonResponse(listing(rows)));
    await clickButton("Models");
    await waitForText(verifyFilename);
    await setToken(token);

    const modelRows = Array.from(dialog().querySelectorAll<HTMLTableRowElement>("tbody tr"));
    const verifyRow = modelRows.find((row) => row.textContent?.includes(verifyFilename));
    const downloadRow = modelRows.find((row) => row.textContent?.includes(downloadFilename));
    if (verifyRow === undefined || downloadRow === undefined) {
      throw new Error("Expected both active model rows");
    }

    expect(verifyRow.textContent).toContain("verifying");
    expect(verifyRow.textContent).not.toContain("downloading");
    expect(verifyRow.querySelector(
      `[aria-label="Verification progress for ${verifyFilename}"]`,
    )).not.toBeNull();
    const verifyCancelButtons = Array.from(verifyRow.querySelectorAll<HTMLButtonElement>("button"))
      .filter((button) => buttonName(button).startsWith("Cancel"));
    expect(verifyCancelButtons.map(buttonName)).toEqual([
      `Cancel verification ${verifyFilename}`,
    ]);
    expect(maybeButton(`Cancel and discard partial ${verifyFilename}`, verifyRow)).toBeUndefined();

    expect(downloadRow.textContent).toContain("downloading");
    expect(downloadRow.querySelector(
      `[aria-label="Download progress for ${downloadFilename}"]`,
    )).not.toBeNull();
    expect(maybeButton(`Cancel (keep partial) ${downloadFilename}`, downloadRow)).not.toBeUndefined();
    expect(maybeButton(`Cancel and discard partial ${downloadFilename}`, downloadRow)).not.toBeUndefined();

    await clickButton(`Cancel verification ${verifyFilename}`, verifyRow);
    await act(async () => {
      await vi.waitFor(() => expect(
        fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"),
      ).toHaveLength(1));
    });
    expect(String(fetchMock.mock.calls.find(([, init]) => init?.method === "POST")?.[0]))
      .toBe(`${apiBase}/models/cancel?discard=false`);
  });

  it("enables Download and Verify by state and token length, and blocks both while busy", async () => {
    const rows = [
      model({ filename: "missing.safetensors", state: "missing" }),
      model({ filename: "partial.safetensors", state: "partial" }),
      model({ filename: "failed.safetensors", state: "failed", reason: "network" }),
      model({ filename: "wrong.safetensors", state: "wrong_size" }),
      model({ filename: "present.safetensors", state: "present" }),
      model({ filename: "verified.safetensors", state: "verified" }),
      model({ filename: "unverified.safetensors", state: "unverified" }),
      model({ filename: "unknown.safetensors", state: "unknown" }),
    ];
    await mountPage(async () => jsonResponse(listing(rows)));
    await clickButton("Models");
    await waitForText("missing.safetensors");
    expect(buttonByName("Download missing.safetensors", dialog()).disabled).toBe(true);
    expect(dialog().textContent).toContain("Enter an admin token of at least 24 characters to enable actions.");
    await setToken("x".repeat(23));
    expect(buttonByName("Download missing.safetensors", dialog()).disabled).toBe(true);
    await setToken("x".repeat(24));
    for (const filename of ["missing.safetensors", "partial.safetensors", "failed.safetensors", "wrong.safetensors"]) {
      expect(buttonByName(`Download ${filename}`, dialog()).disabled).toBe(false);
    }
    for (const filename of ["wrong.safetensors", "present.safetensors", "verified.safetensors", "unverified.safetensors"]) {
      expect(buttonByName(`Verify ${filename}`, dialog()).disabled).toBe(false);
    }
    expect(buttonByName("Verify missing.safetensors", dialog()).disabled).toBe(true);
    expect(buttonByName("Download present.safetensors", dialog()).disabled).toBe(true);
    expect(buttonByName("Download unknown.safetensors", dialog()).disabled).toBe(true);
    // Cancel shows only on the running row, so no row that is not running offers one.
    expect([...dialog().querySelectorAll("button")].filter((button) => /^Cancel/.test(button.getAttribute("aria-label") ?? ""))).toEqual([]);

    await unmountPage();
    await mountPage(async () => jsonResponse(listing([
      model({ filename: "busy-download.safetensors", state: "missing" }),
      model({ filename: "busy-verify.safetensors", state: "verified" }),
      model({ filename: "active.safetensors", state: "downloading", bytes_done: 1, total: 100 }),
    ], "reachable", true)));
    await clickButton("Models");
    await waitForText("Another operation is running");
    expect(buttonByName("Cancel (keep partial) active.safetensors", dialog()).disabled).toBe(true);
    await setToken("x".repeat(24));
    expect(buttonByName("Download busy-download.safetensors", dialog()).disabled).toBe(true);
    expect(buttonByName("Verify busy-verify.safetensors", dialog()).disabled).toBe(true);
    expect(buttonByName("Cancel (keep partial) active.safetensors", dialog()).disabled).toBe(false);
    expect(buttonByName("Cancel and discard partial active.safetensors", dialog()).disabled).toBe(false);
  });

  it("sends Download, Verify and Cancel requests with filename, methods, token and discard query", async () => {
    const rows = [
      model({ filename: "style-model.safetensors", state: "missing" }),
      model({ filename: "verified.safetensors", state: "verified" }),
      model({ filename: "active.safetensors", state: "downloading", bytes_done: 1, total: 100 }),
    ];
    await mountPage(async (_input, init) => init?.method === "POST"
      ? jsonResponse(String(init.body ?? "").includes("cancel") ? { cancelled: true } : model(), 202)
      : jsonResponse(listing(rows)));
    await clickButton("Models");
    await waitForText("style-model.safetensors");
    await setToken(token);

    await clickButton("Download style-model.safetensors", dialog());
    await act(async () => { await vi.waitFor(() => expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1)); });
    await clickButton("Verify verified.safetensors", dialog());
    await act(async () => { await vi.waitFor(() => expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(2)); });
    await clickButton("Cancel (keep partial) active.safetensors", dialog());
    await act(async () => { await vi.waitFor(() => expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(3)); });
    await clickButton("Cancel and discard partial active.safetensors", dialog());
    await clickButton("Cancel and discard partial", discardDialog()!);
    await act(async () => { await vi.waitFor(() => expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(4)); });

    const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posts.map(([url]) => String(url))).toEqual([
      `${apiBase}/models/style-model.safetensors/download`,
      `${apiBase}/models/verified.safetensors/verify`,
      `${apiBase}/models/cancel?discard=false`,
      `${apiBase}/models/cancel?discard=true`,
    ]);
    posts.forEach(([, init]) => expect(new Headers(init?.headers).get("X-Admin-Token")).toBe(token));
    expect(modelGets()).toHaveLength(5);
  });

  it("asks before Cancel and discard partial deletes a download, naming the model, and Keep downloading sends nothing", async () => {
    const rows = [
      model({ filename: "other.safetensors", state: "missing" }),
      model({ filename: "active.safetensors", state: "downloading", bytes_done: 1, total: 100 }),
    ];
    await mountPage(async (_input, init) => init?.method === "POST" ? jsonResponse({ cancelled: true }, 202) : jsonResponse(listing(rows)));
    await clickButton("Models");
    await waitForText("active.safetensors");
    await setToken(token);
    const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(discardDialog()).toBeNull();

    await clickButton("Cancel and discard partial active.safetensors", dialog());
    const asked = discardDialog()!;
    expect(asked.textContent).toContain("Delete the downloaded part?");
    expect(asked.textContent).toContain("The part of active.safetensors downloaded so far will be deleted, and downloading it again starts from the beginning.");
    expect(posts()).toHaveLength(0);
    // Safe action left, the default style and the initial focus; the destructive one right, red.
    const buttons = Array.from(asked.querySelectorAll<HTMLButtonElement>("button")).filter((button) => button.getAttribute("aria-label") !== "Close");
    expect(buttons.map(buttonName)).toEqual(["Keep downloading", "Cancel and discard partial"]);
    expect(buttons[0]!.hasAttribute("data-autofocus")).toBe(true);
    expect(buttons[0]!.getAttribute("data-variant")).toBe("default");
    expect(buttons[1]!.style.getPropertyValue("--button-bg")).toContain("red");
    expect(asked.querySelector('button[aria-label="Close"]')).not.toBeNull();

    // Keep downloading and the close button leave the download alone, with the drawer open.
    await clickButton("Keep downloading", asked);
    expect(discardDialog()).toBeNull();
    expect(posts()).toHaveLength(0);
    await clickButton("Cancel and discard partial active.safetensors", dialog());
    await clickButton("Close", discardDialog()!);
    expect(discardDialog()).toBeNull();
    expect(posts()).toHaveLength(0);
    expect(dialog().textContent).toContain("active.safetensors");

    // Cancel (keep partial) still goes at once, and Escape closes the question alone.
    await clickButton("Cancel and discard partial active.safetensors", dialog());
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(discardDialog()).toBeNull();
    expect(dialog().textContent).toContain("active.safetensors");
    expect(posts()).toHaveLength(0);
    await clickButton("Cancel (keep partial) active.safetensors", dialog());
    await act(async () => { await vi.waitFor(() => expect(posts()).toHaveLength(1)); });
    expect(String(posts()[0]![0])).toBe(`${apiBase}/models/cancel?discard=false`);
  });

  it("closes the discard question once the named download has finished, turned into a verification or left the list, so confirming cannot cancel another job", async () => {
    const downloading = model({ filename: "active.safetensors", state: "downloading", operation: "download", bytes_done: 1, total: 100 });
    const outcomes: [string, ModelRow[]][] = [
      ["finished", [model({ filename: "active.safetensors", state: "verified" })]],
      // The engine reports a verification as downloading with operation verify.
      ["a verification of the same file", [model({ filename: "active.safetensors", state: "downloading", operation: "verify", bytes_done: 1, total: 100 })]],
      ["gone from the list", [model({ filename: "other.safetensors", state: "missing" })]],
    ];
    for (const [outcome, after] of outcomes) {
      let rows = [downloading];
      await mountPage(async (_input, init) => init?.method === "POST" ? jsonResponse({ cancelled: true }, 202) : jsonResponse(listing(rows)));
      await clickButton("Models");
      await waitForText("active.safetensors");
      await setToken(token);
      await clickButton("Cancel and discard partial active.safetensors", dialog());
      expect(discardDialog(), outcome).not.toBeNull();
      // Still downloading after a refresh: the question stays.
      await clickButton("Refresh", dialog());
      await waitForText("active.safetensors");
      expect(discardDialog(), outcome).not.toBeNull();
      rows = after;
      await clickButton("Refresh", dialog());
      await act(async () => { await vi.waitFor(() => expect(discardDialog(), outcome).toBeNull()); });
      expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"), outcome).toHaveLength(0);
      await unmountPage();
    }
  });

  it("holds Refresh in the drawer's header, before Close, and nowhere else", async () => {
    await mountPage();
    await clickButton("Models");
    await waitForText("style-model.safetensors");
    const header = dialog().querySelector<HTMLElement>(".mantine-Drawer-header")!;
    const names = Array.from(header.children).map((child) => child.textContent || child.getAttribute("aria-label"));
    expect(names).toEqual(["Models", "Refresh", "Close"]);
    expect(Array.from(dialog().querySelectorAll("button")).filter((button) => buttonName(button) === "Refresh")).toHaveLength(1);
    expect(header.querySelector('button[aria-label="Close"]')).not.toBeNull();
    // The title alone names the dialog.
    const content = dialog().querySelector<HTMLElement>('[role="dialog"]')!;
    expect(document.getElementById(content.getAttribute("aria-labelledby") ?? "")?.textContent).toBe("Models");
  });

  it("shows only safe mapped action errors and makes them dismissible", async () => {
    // The api's codes choose the message; a body without a code, such as a proxy's error page, is
    // read by its status, and the detail text is never matched or shown.
    const cases = [
      [403, "forbidden", "forbidden", "The admin token was rejected, or this page's host or origin is not allowed."],
      [403, "admin_token_not_configured", "admin token is not configured", "The api has no admin token configured. Set WAIFU_ADMIN_TOKEN in .env and restart the api."],
      [409, "model_busy", "busy", "Another operation is running."],
      [409, "model_already_present", "already_present", "That model is already present. Use Verify."],
      [409, "model_not_present", "not_present", "Download it first."],
      [404, "unknown_model", "unknown model", "Unknown model."],
      [502, "helper_rejected", "helper rejected the request", "The helper rejected the api's token."],
      [503, "helper_unreachable", "helper unreachable", "The download helper is unreachable."],
      [403, undefined, "sensitive response body", "The admin token was rejected, or this page's host or origin is not allowed."],
      [404, undefined, "sensitive response body", "Unknown model."],
      [502, undefined, "sensitive response body", "The helper rejected the api's token."],
      [503, undefined, "sensitive response body", "The download helper is unreachable."],
      [409, undefined, "busy", "Request failed."],
      [422, "validation_error", "sensitive response body", "Request failed."],
      [500, "http_error", "sensitive response body", "Request failed."],
      [500, undefined, "sensitive response body", "Request failed."],
    ] as const;
    for (const [status, code, detail, expected] of cases) {
      await unmountPage();
      await mountPage(async (_input, init) => init?.method === "POST"
        ? jsonResponse(code === undefined ? { detail } : { detail, code }, status)
        : jsonResponse(listing()));
      await clickButton("Models");
      await waitForText("style-model.safetensors");
      await setToken(token);
      await clickButton("Download style-model.safetensors", dialog());
      await waitForAlertText(expected);
      expect(dialog().textContent).not.toContain(detail === "sensitive response body" ? detail : "untrusted API detail");
      await clickButton("Dismiss model error", dialog());
      expect(dialog().textContent).not.toContain(expected);
    }
  });

  it("maps stale action conflicts and refreshes the model list for download, verify and cancel", async () => {
    vi.useFakeTimers();
    const errorText =
      "The helper and the api read different model locks. Restart them (see the notice above) and try again.";
    const actions = [
      {
        row: model({ filename: "stale.safetensors", state: "missing" }),
        button: "Download stale.safetensors",
        url: `${apiBase}/models/stale.safetensors/download`,
      },
      {
        row: model({ filename: "stale.safetensors", state: "present" }),
        button: "Verify stale.safetensors",
        url: `${apiBase}/models/stale.safetensors/verify`,
      },
      {
        row: model({
          filename: "stale.safetensors",
          state: "downloading",
          operation: "download",
          bytes_done: 1,
          total: 10,
        }),
        button: "Cancel (keep partial) stale.safetensors",
        url: `${apiBase}/models/cancel?discard=false`,
      },
    ] as const;

    for (const action of actions) {
      await unmountPage();
      let reads = 0;
      await mountPage(async (_input, init) => {
        if (init?.method === "POST") return jsonResponse({ detail: "stale", code: "models_lock_stale" }, 409);
        reads += 1;
        return jsonResponse(reads === 1
          ? listing([action.row])
          : listing([action.row], "stale"));
      });
      await clickButton("Models");
      await waitForText("stale.safetensors");
      await setToken(token);
      expect(modelGets()).toHaveLength(1);

      await clickButton(action.button, dialog());
      await waitForAlertText(errorText);
      expect(modelGets()).toHaveLength(2);
      await waitForText("The helper and the api read different model locks.");
      expect(dialog().textContent).not.toContain("Reading models…");
      const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
      expect(posts).toHaveLength(1);
      expect(String(posts[0]?.[0])).toBe(action.url);
    }
  });

  it("never stores or exposes the token and never sends it in a URL", async () => {
    const secret = "a-never-persisted-admin-token-value";
    const storageSet = vi.spyOn(Storage.prototype, "setItem");
    const cookieSet = vi.spyOn(document, "cookie", "set");
    await mountPage(async (_input, init) => init?.method === "POST"
      ? jsonResponse({ detail: secret }, 500)
      : jsonResponse(listing()));
    await clickButton("Models");
    await waitForText("style-model.safetensors");
    expect(dialog().querySelector<HTMLInputElement>('input[type="password"]')?.autocomplete).toBe("new-password");
    await setToken(secret);
    await clickButton("Download style-model.safetensors", dialog());
    await waitForText("Request failed.");

    expect(storageSet).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(cookieSet).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.every(([url]) => !String(url).includes(secret))).toBe(true);
    expect(document.body.textContent).not.toContain(secret);
    expect(dialog().textContent).not.toContain(secret);
    const withoutTokenField = document.body.cloneNode(true) as HTMLElement;
    withoutTokenField.querySelectorAll('input[type="password"]').forEach((field) => field.remove());
    expect(withoutTokenField.innerHTML).not.toContain(secret);
  });

  it("shows a local error and sends no token when the configured api is cross-origin", async () => {
    await mountPage(async () => jsonResponse(listing()));
    await clickButton("Models");
    await waitForText("style-model.safetensors");
    vi.stubEnv("VITE_API_BASE", "https://remote.example.test/api");
    await setToken(token);
    await clickButton("Download style-model.safetensors", dialog());
    await waitForText("The admin token is only sent to this page's own origin.");
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("X-Admin-Token")).toBeNull();
  });

  it("shows the host path instead of Download for a non-downloadable local LoRA", async () => {
    await mountPage(async () => jsonResponse(listing([
      model({ filename: "local-detail.safetensors", kind: "lora", downloadable: false, state: "unknown" }),
    ])));
    await clickButton("Models");
    await waitForText("local-detail.safetensors");
    expect(dialog().textContent).toContain("Put the file in models/loras/local-detail.safetensors");
    // In the table the path sits in its column's stack as it is, with no card's line of its own.
    const path = Array.from(dialog().querySelectorAll<HTMLElement>("td p")).find((element) => element.textContent === "Put the file in models/loras/local-detail.safetensors")!;
    expect(path.parentElement!.style.flexBasis).toBe("");
    expect(maybeButton("Download local-detail.safetensors", dialog())).toBeUndefined();
    expect(dialog().textContent).not.toContain(["load-models", "into-volume.sh"].join("-"));
    expect(dialog().textContent).not.toContain("Copy the file to");
  });

  it("sets the licence link target and rel and wraps long filenames", async () => {
    const longName = `${"very-long-model-name-".repeat(10)}.safetensors`;
    await mountPage(async () => jsonResponse(listing([
      model({ filename: longName, license: "A very long licence text that remains visible without truncation" }),
    ])));
    await clickButton("Models");
    await waitForText(longName);
    const source = Array.from(dialog().querySelectorAll<HTMLAnchorElement>("a"))
      .find((anchor) => anchor.textContent === "Source");
    expect(source?.getAttribute("target")).toBe("_blank");
    expect(source?.getAttribute("rel")).toBe("noopener noreferrer");
    const filename = Array.from(dialog().querySelectorAll<HTMLElement>("p"))
      .find((element) => element.textContent === longName);
    expect(filename?.style.getPropertyValue("overflow-wrap")).toBe("anywhere");
    expect(dialog().textContent).toContain("A very long licence text that remains visible without truncation");
  });

  it("shows special characters in a local LoRA path as text", async () => {
    const filename = "model name; $(echo unsafe)' tail.safetensors";
    await mountPage(async () => jsonResponse(listing([
      model({ filename, kind: "lora", downloadable: false, state: "unknown" }),
    ])));
    await clickButton("Models");
    await waitForText(filename);
    expect(dialog().textContent).toContain(`Put the file in models/loras/${filename}`);
    expect(dialog().textContent).not.toContain(["load-models", "into-volume.sh"].join("-"));
    expect(dialog().textContent).not.toContain("Copy the file to");
  });

  it("uses new-password autocomplete and Forget token clears field and actions", async () => {
    await mountPage(async () => jsonResponse(listing([
      model({ filename: "missing.safetensors", state: "missing" }),
      model({ filename: "verified.safetensors", state: "verified" }),
      model({ filename: "active.safetensors", state: "downloading", bytes_done: 1, total: 100 }),
    ])));
    await clickButton("Models");
    await waitForText("missing.safetensors");
    const input = dialog().querySelector<HTMLInputElement>('input[type="password"]');
    expect(input?.autocomplete).toBe("new-password");
    expect(buttonByName("Forget token", dialog()).disabled).toBe(true);

    await setToken(token);
    expect(buttonByName("Forget token", dialog()).disabled).toBe(false);
    expect(buttonByName("Download missing.safetensors", dialog()).disabled).toBe(false);
    expect(buttonByName("Verify verified.safetensors", dialog()).disabled).toBe(false);
    expect(buttonByName("Cancel (keep partial) active.safetensors", dialog()).disabled).toBe(false);

    await clickButton("Forget token", dialog());
    expect(input?.value).toBe("");
    expect(buttonByName("Forget token", dialog()).disabled).toBe(true);
    expect(buttonByName("Download missing.safetensors", dialog()).disabled).toBe(true);
    expect(buttonByName("Verify verified.safetensors", dialog()).disabled).toBe(true);
    expect(buttonByName("Cancel (keep partial) active.safetensors", dialog()).disabled).toBe(true);
    expect(buttonByName("Cancel and discard partial active.safetensors", dialog()).disabled).toBe(true);
  });

  it("keeps the token when reopened, refetches, and shows the host models folder note", async () => {
    let reads = 0;
    await mountPage(async () => {
      reads += 1;
      return jsonResponse(listing([model({ filename: `model-${reads}.safetensors` })]));
    });
    await clickButton("Models");
    await waitForText("model-1.safetensors");
    await setToken(token);
    await clickButton("Close", dialog());
    await clickButton("Models");
    await waitForText("model-2.safetensors");
    expect(dialog().querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe(token);
    expect(modelGets()).toHaveLength(2);
    expect(dialog().textContent).toContain("Downloads go into the host models/ folder, the same folder ComfyUI reads.");
    expect(dialog().textContent).not.toContain("Settings are changed in presets/deploy.yaml.");
  });

  it("clears the in-memory token after the page component is remounted", async () => {
    await mountPage(async () => jsonResponse(listing()));
    await clickButton("Models");
    await waitForText("style-model.safetensors");
    await setToken(token);
    await unmountPage();

    await mountPage(async () => jsonResponse(listing()));
    await clickButton("Models");
    await waitForText("style-model.safetensors");
    expect(dialog().querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe("");
    expect(buttonByName("Download style-model.safetensors", dialog()).disabled).toBe(true);
  });
});

describe("Models panel on a phone", () => {
  function stubPhoneWidth(): void {
    vi.stubGlobal("matchMedia", ((media: string) => ({
      matches: media.includes("max-width: 47.999em") || media.includes("max-width: 61.999em") || media.includes("max-width: 63.999em"),
      media,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia);
  }

  async function mountPanel(handler: Handler) {
    stubPhoneWidth();
    vi.stubEnv("VITE_API_BASE", apiBase);
    fetchMock = vi.fn<FetchMock>((input, init) => handler(String(input), init));
    vi.stubGlobal("fetch", fetchMock);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(<AppProviders><ModelsPanel opened onClose={() => undefined} /></AppProviders>);
    });
  }

  function card(filename: string): HTMLElement {
    const found = Array.from(dialog().querySelectorAll<HTMLElement>("[data-model-card]"))
      .find((element) => document.getElementById(element.getAttribute("aria-labelledby") ?? "")?.textContent === filename);
    if (found === undefined) throw new Error(`Expected the card of ${filename}`);
    return found;
  }

  /** A card's fields, each label with its value's text. */
  function fields(element: HTMLElement): Record<string, string> {
    const terms = Array.from(element.querySelectorAll("dt"));
    return Object.fromEntries(terms.map((term) => [term.textContent ?? "", term.nextElementSibling?.textContent ?? ""]));
  }

  it("lists each lock row as a card with its name, every field and its actions, named as in the table", async () => {
    const rows = [
      model({ filename: "missing.safetensors", needed: true }),
      model({ filename: "download.safetensors", needed: false, state: "downloading", operation: "download", bytes_done: 3 * 1024 ** 3, total: 8 * 1024 ** 3 }),
      model({ filename: "verify.safetensors", needed: false, state: "downloading", operation: "verify", bytes_done: 4, total: 10 }),
      model({ filename: "local-lora.safetensors", kind: "lora", needed: false, downloadable: false, state: "present", size: 1024 ** 3, license: "CreativeML" }),
    ];
    await mountPanel(async (_input, init) => (init?.method === "POST" ? jsonResponse({}, 202) : jsonResponse(listing(rows))));
    await waitForText("missing.safetensors");
    await setToken(token);
    // No table: the list is one card for each row, in order, labelled by its file name.
    expect(dialog().querySelector("table")).toBeNull();
    const section = dialog().querySelector<HTMLElement>('section[aria-label="Locked models"]')!;
    const cards = Array.from(section.querySelectorAll<HTMLElement>("li[data-model-card]"));
    expect(cards.map((element) => document.getElementById(element.getAttribute("aria-labelledby")!)?.textContent))
      .toEqual(rows.map((row) => row.filename));

    const missing = card("missing.safetensors");
    expect(Object.keys(fields(missing))).toEqual(["Kind", "State", "Size", "Licence"]);
    expect(fields(missing)).toEqual({ Kind: "checkpoint", State: "missingneeded", Size: "8.0 GiB", Licence: "OpenRAIL++ Source" });
    const source = missing.querySelector<HTMLAnchorElement>("dd a")!;
    expect(source.textContent).toBe("Source");
    expect(source.getAttribute("href")).toBe("https://models.example.test/style-preset");
    expect(source.getAttribute("target")).toBe("_blank");
    expect(source.getAttribute("rel")).toBe("noopener noreferrer");
    const actions = missing.querySelector<HTMLElement>('[role="group"][aria-label="Actions"]')!;
    expect(Array.from(actions.querySelectorAll("button")).map(buttonName)).toEqual(["Download missing.safetensors", "Verify missing.safetensors"]);
    expect(buttonByName("Download missing.safetensors", actions).disabled).toBe(false);
    expect(buttonByName("Verify missing.safetensors", actions).disabled).toBe(true);

    const download = card("download.safetensors");
    expect(fields(download).State).toBe("downloading3.0 of 8.0 GiB");
    expect(download.querySelector('[aria-label="Download progress for download.safetensors"]')).not.toBeNull();
    expect(Array.from(download.querySelectorAll("button")).map(buttonName)).toEqual([
      "Download download.safetensors", "Verify download.safetensors",
      "Cancel (keep partial) download.safetensors", "Cancel and discard partial download.safetensors",
    ]);
    const verify = card("verify.safetensors");
    expect(fields(verify).State).toContain("verifying");
    expect(verify.querySelector('[aria-label="Verification progress for verify.safetensors"]')).not.toBeNull();
    expect(Array.from(verify.querySelectorAll("button")).map(buttonName)).toEqual([
      "Download verify.safetensors", "Verify verify.safetensors", "Cancel verification verify.safetensors",
    ]);
    const local = card("local-lora.safetensors");
    expect(fields(local)).toEqual({ Kind: "lora", State: "present", Size: "1.0 GiB", Licence: "CreativeML Source" });
    expect(local.textContent).toContain("Put the file in models/loras/local-lora.safetensors");
    // In a card the path takes a line of its own above the buttons.
    const path = Array.from(local.querySelectorAll<HTMLElement>("p")).find((element) => element.textContent === "Put the file in models/loras/local-lora.safetensors")!;
    expect(path.parentElement!.style.flexBasis).toBe("100%");
    expect(Array.from(local.querySelectorAll("button")).map(buttonName)).toEqual(["Verify local-lora.safetensors"]);

    // The card's actions send what the table's do.
    await clickButton("Download missing.safetensors", missing);
    await clickButton("Cancel and discard partial download.safetensors", download);
    await clickButton("Cancel and discard partial", discardDialog()!);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST").map(([input]) => String(input).replace(apiBase, ""))).toEqual([
      "/models/missing.safetensors/download", "/models/cancel?discard=true",
    ]);
  });
});
