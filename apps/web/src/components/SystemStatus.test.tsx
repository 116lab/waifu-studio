import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StatusResponse } from "../api/client";
import { createTranslator } from "../i18n/translate";
import { AppProviders } from "../theme";
import Layout from "./shell/Layout";
import {
  copySafely,
  formatGibibytes,
  formatQueueText,
  presenceBadge,
} from "./tools/SystemStatus";

type FetchMock = typeof fetch;
type StatusHandler = () => Promise<Response>;

const apiBase = "https://api.example.test/base";
const reachableStatus: StatusResponse = {
  backend: {
    backend_version: "0.3.0",
    devices: [
      { name: "NVIDIA GPU", vram_free: 7_516_192_768, vram_total: 8_589_934_592 },
    ],
    pytorch_version: "2.6.0",
    queue: { running: 2, pending: 3 },
    reachable: true,
  },
  deployment: {
    default: "base-preset",
    presets: [
      {
        loras: [{ name: "detail.safetensors", present: true }],
        model: "base-preset.safetensors",
        model_present: true,
        name: "base-preset",
      },
    ],
  },
};

const emptyDeploymentStatus: StatusResponse = {
  ...reachableStatus,
  deployment: { default: null, presets: [] },
};

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let fetchMock: ReturnType<typeof vi.fn<FetchMock>>;

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

async function mountStatusPage(
  statusHandler: StatusHandler = async () => jsonResponse(reachableStatus),
): Promise<HTMLDivElement> {
  vi.stubEnv("VITE_API_BASE", apiBase);
  fetchMock = vi.fn<FetchMock>(async (input, init) => {
    if (
      String(input) === `${apiBase}/status` &&
      (init?.method ?? "GET") === "GET"
    ) {
      return statusHandler();
    }
    if (
      String(input) === `${apiBase}/models` &&
      (init?.method ?? "GET") === "GET"
    ) {
      return jsonResponse({ helper: "reachable", busy: false, models: [] });
    }
    throw new Error(`Unexpected request ${(init?.method ?? "GET")} ${String(input)}`);
  });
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

function statusCalls() {
  return fetchMock.mock.calls.filter(([input]) => String(input) === `${apiBase}/status`);
}

async function clickButton(name: string, scope: ParentNode = document.body) {
  await act(async () => {
    buttonByName(name, scope).click();
  });
  await vi.waitFor(() => expect(document.querySelector("[data-lazy-surface-pending]")).toBeNull());
}

async function waitForText(text: string) {
  await act(async () => {
    await vi.waitFor(() => expect(document.body.textContent).toContain(text));
  });
}

function dialog(): HTMLElement {
  const found = document.body.querySelector<HTMLElement>('[data-testid="system-status-drawer"]');
  if (found === null) throw new Error("Expected the System status drawer");
  return found;
}

function headingByName(scope: ParentNode, name: string): HTMLElement {
  const found = Array.from(
    scope.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6, [role=heading]"),
  ).find((heading) => heading.textContent?.trim() === name);
  if (found === undefined) throw new Error(`Expected heading named ${name}`);
  return found;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function expectWrappedWithoutClamp(element: Element | null): void {
  expect(element).not.toBeNull();
  expect(element?.hasAttribute("data-line-clamp")).toBe(false);
  expect((element as HTMLElement | null)?.style.getPropertyValue("-webkit-line-clamp")).toBe("");
  expect((element as HTMLElement | null)?.style.getPropertyValue("overflow-wrap")).toBe("anywhere");
}

afterEach(async () => {
  if (root !== undefined) {
    await act(async () => root?.unmount());
  }
  root = undefined;
  container?.remove();
  container = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("System status helpers", () => {
  it("formats bytes as one decimal place using binary gibibytes", () => {
    expect(formatGibibytes(8_585_216_000)).toBe("8.0");
    expect(formatGibibytes(7_440_695_296)).toBe("6.9");
  });

  it("formats queue counts and null as unknown", () => {
    expect(formatQueueText(createTranslator("en"), { running: 2, pending: 3 })).toBe(
      "Queue: 2 running, 3 pending",
    );
    expect(formatQueueText(createTranslator("en"), null)).toBe("Queue: unknown");
  });

  it("maps presence to found, missing and unknown badge colors", () => {
    expect(presenceBadge(true)).toEqual({ label: "found", color: "green" });
    expect(presenceBadge(false)).toEqual({ label: "missing", color: "red" });
    expect(presenceBadge(null)).toEqual({ label: "unknown", color: "gray" });
  });

  it("ignores clipboard errors when the browser clipboard is unavailable", () => {
    const copy = vi.fn(() => {
      throw new Error("clipboard unavailable");
    });

    expect(() => copySafely(copy)).not.toThrow();
    expect(copy).toHaveBeenCalledOnce();
  });
});

describe("System status", () => {
  it("opens as a right drawer and explains a deployment without a preset", async () => {
    await mountStatusPage(async () => jsonResponse(emptyDeploymentStatus));
    await clickButton("System");
    await waitForText("No model is deployed. Follow docs/adding-models.md, then restart the api.");
    expect(document.body.querySelector(".mantine-Drawer-content")).not.toBeNull();
    expect(document.body.querySelector(".mantine-Modal-content")).toBeNull();
    expect(dialog().style.getPropertyValue("--drawer-justify")).toBe("flex-end");
    expect(dialog().textContent).toContain("Default model: none");
    expect(dialog().textContent).toContain("No model is deployed. Follow docs/adding-models.md, then restart the api.");
  });

  it("fetches only after opening, shows typed reachable fields and uses the configured api base", async () => {
    const target = await mountStatusPage();
    expect(statusCalls()).toHaveLength(0);

    const systemButton = buttonByName("System", target);
    expect(systemButton.tagName).toBe("BUTTON");
    await act(async () => systemButton.click());
    await waitForText("Queue: 2 running, 3 pending");

    expect(statusCalls()).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledWith(`${apiBase}/status`, { method: "GET" });
    expect(dialog().textContent).toContain("ComfyUI reachable");
    expect(dialog().textContent).toContain("ComfyUI 0.3.0");
    expect(dialog().textContent).toContain("PyTorch 2.6.0");
    expect(dialog().textContent).toContain("NVIDIA GPU: 7.0 of 8.0 GiB free");
    expect(dialog().textContent).toContain("Default model: base-preset");
    expect(dialog().textContent).toContain("base-preset: base-preset.safetensors");
    expect(dialog().textContent).toContain("LoRA detail.safetensors");
    expect(dialog().textContent).toContain("found");
    expect(
      dialog().querySelector<HTMLElement>('[aria-labelledby="system-status-backend-heading"] .mantine-Badge-root')?.style
        .getPropertyValue("--badge-bg"),
    ).toContain("green");
    expect(dialog().textContent).not.toContain('"backend"');
    expect(dialog().textContent).toContain("Settings are changed in presets/deploy.yaml (local/deploy.yaml overrides it).");
    const sectionIds = Array.from(dialog().querySelectorAll('section[aria-labelledby^="system-status-"]')).map((section) =>
      section.getAttribute("aria-labelledby"),
    );
    const headingNames = ["Backend", "Deployment", "If something looks wrong"];
    expect(sectionIds).toEqual([
      "system-status-backend-heading",
      "system-status-deployment-heading",
      "system-status-remediation-heading",
    ]);
    expect(headingNames.map((name) => headingByName(dialog(), name).tagName)).toEqual([
      "H3",
      "H3",
      "H3",
    ]);
  });

  it("shows a loader and Reading status while the request is pending", async () => {
    let resolveStatus: ((response: Response) => void) | undefined;
    await mountStatusPage(
      () => new Promise<Response>((resolve) => { resolveStatus = resolve; }),
    );
    await clickButton("System");

    expect(statusCalls()).toHaveLength(1);
    expect(dialog().textContent).toContain("Reading status…");
    expect(dialog().querySelector(".mantine-Loader-root")).not.toBeNull();

    await act(async () => resolveStatus?.(jsonResponse(reachableStatus)));
    await waitForText("ComfyUI reachable");
  });

  it("refreshes on demand and does not poll", async () => {
    const interval = vi.spyOn(window, "setInterval");
    let reads = 0;
    await mountStatusPage(async () => {
      reads += 1;
      return jsonResponse({
        ...reachableStatus,
        deployment: { ...reachableStatus.deployment, default: `preset-${reads}` },
      });
    });
    await clickButton("System");
    await waitForText("Default model: preset-1");
    expect(statusCalls()).toHaveLength(1);
    expect(interval).not.toHaveBeenCalled();

    await clickButton("Refresh", dialog());
    await waitForText("Default model: preset-2");
    expect(statusCalls()).toHaveLength(2);
    expect(interval).not.toHaveBeenCalled();
  });

  it("resets on close, reloads after reopening, and ignores an older response", async () => {
    const oldStatus: StatusResponse = {
      ...reachableStatus,
      deployment: { ...reachableStatus.deployment, default: "old-preset" },
    };
    const staleResponse = deferred<Response>();
    const newestResponse = deferred<Response>();
    const responses = [
      Promise.resolve(jsonResponse(oldStatus)),
      Promise.resolve(jsonResponse({ detail: "old failure" }, 503)),
      staleResponse.promise,
      newestResponse.promise,
    ];
    let reads = 0;
    await mountStatusPage(() => responses[reads++]!);
    await clickButton("System");
    await waitForText("Default model: old-preset");

    await clickButton("Refresh", dialog());
    await waitForText("old failure");
    await clickButton("Close", dialog());
    await act(async () => {
      await vi.waitFor(() => expect(document.body.querySelector('[data-testid="system-status-drawer"] .mantine-Drawer-content')).toBeNull());
    });

    await clickButton("System");
    expect(statusCalls()).toHaveLength(3);
    expect(dialog().textContent).toContain("Reading status…");
    expect(dialog().textContent).not.toContain("old-preset");
    expect(dialog().textContent).not.toContain("old failure");

    await clickButton("Close", dialog());
    await act(async () => {
      await vi.waitFor(() => expect(document.body.querySelector('[data-testid="system-status-drawer"] .mantine-Drawer-content')).toBeNull());
    });
    await clickButton("System");
    expect(statusCalls()).toHaveLength(4);
    expect(dialog().textContent).toContain("Reading status…");
    expect(dialog().textContent).not.toContain("old-preset");

    const newestStatus: StatusResponse = {
      ...reachableStatus,
      deployment: { ...reachableStatus.deployment, default: "newest-preset" },
    };
    await act(async () => newestResponse.resolve(jsonResponse(newestStatus)));
    await waitForText("Default model: newest-preset");
    await act(async () => staleResponse.resolve(jsonResponse(oldStatus)));

    expect(dialog().textContent).toContain("Default model: newest-preset");
    expect(dialog().textContent).not.toContain("Default model: old-preset");
  });

  it("shows unreachable state, unknown presence, and only backend recovery commands", async () => {
    const status: StatusResponse = {
      backend: {
        backend_version: null,
        devices: [],
        pytorch_version: null,
        queue: null,
        reachable: false,
      },
      deployment: {
        default: "base-preset",
        presets: [
          {
            loras: [{ name: "detail.safetensors", present: null }],
            model: "base-preset.safetensors",
            model_present: null,
            name: "base-preset",
          },
        ],
      },
    };
    await mountStatusPage(async () => jsonResponse(status));
    await clickButton("System");
    await waitForText("ComfyUI unreachable");

    expect(dialog().textContent).toContain("No GPU reported");
    expect(dialog().textContent).toContain("Queue: unknown");
    expect(dialog().textContent).toContain("ComfyUI unknown");
    expect(dialog().textContent).toContain("PyTorch unknown");
    expect(dialog().textContent).toContain("unknown");
    expect(dialog().textContent).toContain("docker compose ps");
    expect(dialog().textContent).toContain("make up");
    expect(dialog().textContent).not.toContain("scripts/fetch-models.sh");
    expect(
      dialog().querySelector<HTMLElement>('[aria-labelledby="system-status-backend-heading"] .mantine-Badge-root')?.style
        .getPropertyValue("--badge-bg"),
    ).toContain("red");
    expect(
      Array.from(
        dialog().querySelectorAll('[aria-labelledby="system-status-deployment-heading"] .mantine-Badge-root'),
      ).map((badge) => badge.textContent?.trim()),
    ).toEqual(["unknown", "unknown"]);
  });

  it("shows missing model repair commands", async () => {
    const status: StatusResponse = {
      ...reachableStatus,
      deployment: {
        ...reachableStatus.deployment,
        presets: [{ ...reachableStatus.deployment.presets[0]!, model_present: false }],
      },
    };
    await mountStatusPage(async () => jsonResponse(status));
    await clickButton("System");
    await waitForText("missing");

    expect(Array.from(dialog().querySelectorAll("code")).map((element) => element.textContent)).toEqual(["scripts/fetch-models.sh"]);
    expect(buttonByName("Open Models to download it", dialog())).not.toBeNull();
    expect(dialog().textContent).not.toContain("docker compose ps");
    expect(
      dialog().querySelector('[aria-labelledby="system-status-deployment-heading"]')?.textContent,
    ).toContain("missing");
    const remediationText = dialog().textContent ?? "";
    expect(remediationText.indexOf("Open Models to download it")).toBeLessThan(
      remediationText.indexOf("scripts/fetch-models.sh"),
    );
    await clickButton("Open Models to download it", dialog());
    await act(async () => {
      await vi.waitFor(() => expect(document.body.textContent).toContain("No models are locked. See docs/adding-models.md."));
    });
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === `${apiBase}/models`)).toHaveLength(1);
  });

  it("shows the missing LoRA file path without a copy command", async () => {
    const status: StatusResponse = {
      ...reachableStatus,
      deployment: {
        ...reachableStatus.deployment,
        presets: [{
          ...reachableStatus.deployment.presets[0]!,
          loras: [{ name: "detail.safetensors", present: false }],
        }],
      },
    };
    await mountStatusPage(async () => jsonResponse(status));
    await clickButton("System");
    await waitForText("Put the file in models/loras/detail.safetensors");

    expect(dialog().textContent).not.toContain("scripts/fetch-models.sh");
    expect(dialog().textContent).not.toContain(["load-models", "into-volume.sh"].join("-"));
    expect(dialog().textContent).not.toContain("Copy the file to");
    expect(buttonByName("Open Models to download it", dialog())).not.toBeNull();
  });

  it("shows a host path for each missing LoRA", async () => {
    const status: StatusResponse = {
      ...reachableStatus,
      deployment: {
        ...reachableStatus.deployment,
        presets: [{
          ...reachableStatus.deployment.presets[0]!,
          loras: [
            { name: "a.safetensors", present: false },
            { name: "b.safetensors", present: false },
          ],
        }],
      },
    };
    await mountStatusPage(async () => jsonResponse(status));
    await clickButton("System");
    await waitForText("Put the file in models/loras/a.safetensors");
    expect(dialog().textContent).toContain("Put the file in models/loras/b.safetensors");
    expect(dialog().textContent).not.toContain(["load-models", "into-volume.sh"].join("-"));
    expect(dialog().textContent).not.toContain("Copy the file to");
  });

  it("shows special characters in the missing LoRA path as text", async () => {
    const filename = "model name; $(echo unsafe)' tail.safetensors";
    const status: StatusResponse = {
      ...reachableStatus,
      deployment: {
        ...reachableStatus.deployment,
        presets: [{
          ...reachableStatus.deployment.presets[0]!,
          loras: [{ name: filename, present: false }],
        }],
      },
    };
    await mountStatusPage(async () => jsonResponse(status));
    await clickButton("System");
    await waitForText(`Put the file in models/loras/${filename}`);
    expect(dialog().textContent).not.toContain(["load-models", "into-volume.sh"].join("-"));
    expect(dialog().textContent).not.toContain("Copy the file to");
  });

  it("wraps long status names and gives duplicate device names unique keys", async () => {
    const longName = "x".repeat(200);
    const status: StatusResponse = {
      ...reachableStatus,
      backend: {
        ...reachableStatus.backend,
        devices: [
          { name: longName, vram_free: 8_585_216_000, vram_total: 25_769_648_128 },
          { name: longName, vram_free: 8_585_216_000, vram_total: 25_769_648_128 },
        ],
      },
      deployment: {
        default: longName,
        presets: [{
          ...reachableStatus.deployment.presets[0]!,
          name: longName,
          model: longName,
          loras: [{ name: longName, present: true }],
        }],
      },
    };
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    await mountStatusPage(async () => jsonResponse(status));
    await clickButton("System");
    await waitForText(`Default model: ${longName}`);

    const longRows = Array.from(dialog().querySelectorAll<HTMLElement>("p"))
      .filter((row) => row.textContent?.includes(longName));
    expect(longRows).toHaveLength(5);
    longRows.forEach(expectWrappedWithoutClamp);
    const keyWarnings = consoleError.mock.calls
      .flatMap((args) => args.map(String))
      .filter((message) => message.includes("same key") || message.includes("unique key"));
    expect(keyWarnings).toEqual([]);
  });

  it("does not start another status request when Refresh is clicked while loading", async () => {
    const pending = deferred<Response>();
    await mountStatusPage(() => pending.promise);
    await clickButton("System");

    const refresh = buttonByName("Refresh", dialog());
    expect(refresh.disabled).toBe(true);
    await act(async () => refresh.click());
    expect(statusCalls()).toHaveLength(1);

    await act(async () => pending.resolve(jsonResponse(reachableStatus)));
    await waitForText("ComfyUI reachable");
    expect(buttonByName("Refresh", dialog()).disabled).toBe(false);
  });

  it("shows unknown presence without repair commands", async () => {
    const status: StatusResponse = {
      ...reachableStatus,
      deployment: {
        ...reachableStatus.deployment,
        presets: [{
          ...reachableStatus.deployment.presets[0]!,
          loras: [{ name: "detail.safetensors", present: null }],
          model_present: null,
        }],
      },
    };
    await mountStatusPage(async () => jsonResponse(status));
    await clickButton("System");
    await waitForText("unknown");

    expect(dialog().textContent).not.toContain("scripts/fetch-models.sh");
  });

  it("shows ApiError detail and always keeps the settings path visible", async () => {
    await mountStatusPage(async () =>
      jsonResponse({ detail: "status service is down" }, 503),
    );
    await clickButton("System");
    await waitForText("Unable to read system status.");

    expect(dialog().textContent).toContain("status service is down");
    expect(dialog().textContent).toContain("Settings are changed in presets/deploy.yaml (local/deploy.yaml overrides it).");
    expect(buttonByName("Refresh", dialog())).not.toBeNull();
  });

  it("shows ApiError fallback text and recovers when Refresh succeeds", async () => {
    let reads = 0;
    await mountStatusPage(async () => {
      reads += 1;
      return reads === 1
        ? jsonResponse({}, 503)
        : jsonResponse(reachableStatus);
    });
    await clickButton("System");
    await waitForText("Unable to read system status.");
    // An error with no text of its own shows the fallback alone, not the client's own message.
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("Unable to read system status.");
    expect(dialog().textContent).not.toContain("API request failed");
    expect(dialog().textContent).toContain("Settings are changed in presets/deploy.yaml (local/deploy.yaml overrides it).");

    await clickButton("Refresh", dialog());
    await waitForText("ComfyUI reachable");
    expect(statusCalls()).toHaveLength(2);
    expect(dialog().textContent).toContain("Settings are changed in presets/deploy.yaml (local/deploy.yaml overrides it).");
  });

  it("limits drawer buttons to Refresh, copy actions and the close control", async () => {
    const status: StatusResponse = {
      ...reachableStatus,
      backend: { ...reachableStatus.backend, reachable: false },
    };
    await mountStatusPage(async () => jsonResponse(status));
    await clickButton("System");
    await waitForText("ComfyUI unreachable");

    const names = Array.from(dialog().querySelectorAll<HTMLButtonElement>("button"))
      .map(buttonName)
      .sort();
    expect(names).toEqual([
      "Close",
      "Copy docker compose ps",
      "Copy make up",
      "Refresh",
    ]);
  });

  it("does not throw when copying without navigator.clipboard", async () => {
    const status: StatusResponse = {
      ...reachableStatus,
      backend: { ...reachableStatus.backend, reachable: false },
    };
    await mountStatusPage(async () => jsonResponse(status));
    await clickButton("System");
    await waitForText("ComfyUI unreachable");
    // The page's other code reads the navigator too: the layout's tooltip asks the platform when it unmounts.
    const { platform, userAgent, vendor, maxTouchPoints } = navigator;
    vi.stubGlobal("navigator", { clipboard: undefined, platform, userAgent, vendor, maxTouchPoints });

    const errors: Error[] = [];
    const consoleError = vi.spyOn(console, "error");
    const onWindowError = (event: ErrorEvent) => {
      errors.push(event.error as Error);
      event.preventDefault();
    };
    window.addEventListener("error", onWindowError);
    try {
      await clickButton("Copy docker compose ps", dialog());
    } finally {
      window.removeEventListener("error", onWindowError);
    }
    expect(errors).toEqual([]);
    expect(consoleError).not.toHaveBeenCalled();
  });
});
