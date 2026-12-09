import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../theme";
import {
  TagGroupSelector,
  appendTags,
  tagGroupError,
} from "./TagGroupSelector";
import { ApiError, type TagGroup } from "../../api/client";
import { formatNotice } from "../../i18n";
import { createTranslator } from "../../i18n/translate";
import { expectConfirmLayout } from "../confirmDialogTestKit";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

let root: Root;
let container: HTMLDivElement;

const sampleGroups: TagGroup[] = [
  {
    id: "tg-1",
    name: "Cel Shading",
    kind: "style",
    category: "art_style",
    group: "", description: "",
    tags: ["anime", "cel shading", "vibrant"],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "tg-2",
    name: "Anatomy Fix",
    kind: "negative",
    category: "anatomy",
    group: "", description: "",
    tags: ["bad hands", "extra fingers", "mutated"],
    created_at: "2026-01-02T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
  },
];

let groups: TagGroup[];
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

function response(body: unknown, status = 200) {
  return {
    ok: status < 400,
    status,
    json: async () => body,
  } as Response;
}

async function flush() {
  for (let i = 0; i < 25; i++) {
    await Promise.resolve();
  }
}

function SelectionHarness({
  initialSelected = [],
  onChange,
}: {
  initialSelected?: string[];
  onChange: (ids: string[]) => void;
}) {
  const [ids, setIds] = useState<string[]>(initialSelected);
  return (
    <TagGroupSelector
      selectedIds={ids}
      onSelectedIdsChange={(next) => {
        setIds(next);
        onChange(next);
      }}
      initialGroups={sampleGroups}
      defaultOpened={true}
    />
  );
}

async function setInputValue(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      element instanceof HTMLInputElement
        ? HTMLInputElement.prototype
        : HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    if (setter) {
      setter.call(element, value);
    } else {
      element.value = value;
    }
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

let idSeq = 1;

beforeEach(() => {
  idSeq = 1;
  groups = JSON.parse(JSON.stringify(sampleGroups));
  fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";

    if (url.includes("/tag-groups") && method === "GET") {
      return response(JSON.parse(JSON.stringify(groups)));
    }

    if (url.includes("/tag-groups") && method === "POST") {
      const body = JSON.parse(String(init?.body)) as Partial<TagGroup>;
      const created: TagGroup = {
        id: `tg-created-${idSeq++}`,
        name: body.name ?? "",
        kind: body.kind ?? "style",
        category: body.category ?? "general",
        group: body.group ?? "", description: body.description ?? "",
        tags: body.tags ?? [],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      groups.unshift(created);
      return response(created, 201);
    }

    if (url.includes("/tag-groups/") && method === "PATCH") {
      const id = url.split("/tag-groups/")[1]?.split("?")[0];
      const body = JSON.parse(String(init?.body)) as Partial<TagGroup>;
      const idx = groups.findIndex((g) => g.id === id);
      if (idx !== -1) {
        groups[idx] = {
          ...groups[idx]!,
          ...body,
          updated_at: new Date().toISOString(),
        };
        return response(groups[idx]);
      }
      return response({ detail: "not found" }, 404);
    }

    if (url.includes("/tag-groups/") && method === "DELETE") {
      const id = url.split("/tag-groups/")[1]?.split("?")[0];
      groups = groups.filter((g) => g.id !== id);
      return response(null, 204);
    }

    return response({ detail: "unhandled" }, 500);
  });

  vi.stubGlobal("fetch", fetchMock);

  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("TagGroupSelector", () => {
  it("appendTags merges new tags while avoiding duplicates case-insensitively", () => {
    expect(appendTags("", ["1girl", "smile"])).toBe("1girl, smile");
    expect(appendTags("1girl, smile", ["1girl", "blue hair"])).toBe(
      "1girl, smile, blue hair",
    );
    expect(appendTags("1girl, SMILE", ["smile", "Smile"])).toBe("1girl, SMILE");
    expect(appendTags("solo", [])).toBe("solo");
    // Intra-batch duplicate filtering
    expect(appendTags("1girl", ["solo", "SOLO", "masterpiece"])).toBe(
      "1girl, solo, masterpiece",
    );
    // Trailing comma preservation
    expect(appendTags("1girl, ", ["smile"])).toBe("1girl, smile");
  });

  it("appendTags treats a bracketed group in the prompt as one tag", () => {
    const prompt = "1girl, (red hair, long hair, blush:1.2)";
    expect(appendTags(prompt, ["long hair"])).toBe(`${prompt}, long hair`);
    expect(appendTags(prompt, ["1girl", "(RED HAIR, long hair, blush:1.2)"])).toBe(prompt);
  });

  it("formats error messages via tagGroupError", () => {
    const shown = (error: unknown) => formatNotice(createTranslator("en"), tagGroupError(error));
    expect(shown(new ApiError(409, ["name already exists"]))).toBe("name already exists");
    expect(shown(new ApiError(409, ["a style tag group with this name already exists"], "tag_group_name_conflict", { kind: "style" })))
      .toBe("a style tag group with this name already exists; names are unique per kind regardless of group.");
    // The note follows the code, not the words: an uncoded error with the same text gets none.
    expect(shown(new ApiError(409, ["a style tag group with this name already exists"])))
      .toBe("a style tag group with this name already exists");
    expect(shown(new Error("network error"))).toBe("network error");
    expect(shown("raw error")).toBe("Tag group request failed.");
  });

  it("renders positive style groups and negative groups with category badges", async () => {
    await act(async () => {
      root.render(
        <AppProviders>
          <TagGroupSelector
            selectedIds={[]}
            onSelectedIdsChange={vi.fn()}
            initialGroups={sampleGroups}
            defaultOpened={true}
          />
        </AppProviders>,
      );
    });

    const styleBtn = container.querySelector(
      '[data-testid="tag-group-tg-1"]',
    ) as HTMLElement;
    expect(styleBtn).not.toBeNull();
    expect(styleBtn.textContent).toContain("Cel Shading");
    expect(styleBtn.textContent).toContain("Art style");

    const negBtn = container.querySelector(
      '[data-testid="tag-group-tg-2"]',
    ) as HTMLElement;
    expect(negBtn).not.toBeNull();
    expect(negBtn.textContent).toContain("Anatomy Fix");
    expect(negBtn.textContent).toContain("Anatomy");
  });

  it("selects several groups as toggles and clears the whole selection", async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        <AppProviders>
          <SelectionHarness onChange={onChange} />
        </AppProviders>,
      );
    });
    const button = (id: string) =>
      container.querySelector(`[data-testid="tag-group-${id}"]`) as HTMLButtonElement;
    const count = () =>
      container.querySelector('[data-testid="tag-group-selected-count"]');

    expect(button("tg-1").getAttribute("aria-pressed")).toBe("false");
    expect(count()).toBeNull();

    await act(async () => {
      button("tg-1").click();
    });
    expect(onChange).toHaveBeenLastCalledWith(["tg-1"]);
    expect(button("tg-1").getAttribute("aria-pressed")).toBe("true");

    await act(async () => {
      button("tg-2").click();
    });
    expect(onChange).toHaveBeenLastCalledWith(["tg-1", "tg-2"]);
    expect(button("tg-1").getAttribute("aria-pressed")).toBe("true");
    expect(button("tg-2").getAttribute("aria-pressed")).toBe("true");
    expect(count()?.textContent).toContain("2 selected");

    await act(async () => {
      button("tg-1").click();
    });
    expect(onChange).toHaveBeenLastCalledWith(["tg-2"]);
    expect(button("tg-1").getAttribute("aria-pressed")).toBe("false");
    expect(count()?.textContent).toContain("1 selected");

    await act(async () => {
      button("tg-1").click();
    });
    await act(async () => {
      (container.querySelector('[data-testid="btn-clear-tag-groups"]') as HTMLButtonElement).click();
    });
    expect(onChange).toHaveBeenLastCalledWith([]);
    expect(button("tg-1").getAttribute("aria-pressed")).toBe("false");
    expect(button("tg-2").getAttribute("aria-pressed")).toBe("false");
    expect(count()).toBeNull();
  });

  it("keeps the selected count visible while the list is collapsed and ignores unknown ids", async () => {
    await act(async () => {
      root.render(
        <AppProviders>
          <SelectionHarness initialSelected={["tg-2", "tg-gone"]} onChange={vi.fn()} />
        </AppProviders>,
      );
    });
    await act(async () => {
      (container.querySelector('[data-testid="btn-toggle-tag-groups"]') as HTMLButtonElement).click();
    });

    expect(container.querySelector('[data-testid="tag-group-tg-2"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="tag-group-selected-count"]')?.textContent,
    ).toContain("1 selected");
  });

  it("toggles collapse and expand of tag groups list", async () => {
    await act(async () => {
      root.render(
        <AppProviders>
          <TagGroupSelector
            selectedIds={[]}
            onSelectedIdsChange={vi.fn()}
            initialGroups={sampleGroups}
            defaultOpened={true}
          />
        </AppProviders>,
      );
    });

    const toggleBtn = container.querySelector(
      '[data-testid="btn-toggle-tag-groups"]',
    ) as HTMLButtonElement;
    expect(toggleBtn).not.toBeNull();
    expect(container.querySelector('[data-testid="tag-group-tg-1"]')).not.toBeNull();

    // Click toggle to collapse
    await act(async () => {
      toggleBtn.click();
    });
    expect(container.querySelector('[data-testid="tag-group-tg-1"]')).toBeNull();

    // Click toggle to expand
    await act(async () => {
      toggleBtn.click();
    });
    expect(container.querySelector('[data-testid="tag-group-tg-1"]')).not.toBeNull();
  });

  it("says a failed load of the groups in an alert with Retry, and loads them when Retry is pressed", async () => {
    let failing = true;
    const answer = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      failing && String(input).includes("/tag-groups") && (init?.method ?? "GET") === "GET"
        ? response({ detail: "Tag groups are unavailable", code: "unavailable" }, 503)
        : answer(input, init));
    await act(async () => {
      root.render(
        <AppProviders>
          <TagGroupSelector selectedIds={[]} onSelectedIdsChange={vi.fn()} defaultOpened={true} />
        </AppProviders>,
      );
    });
    await flush();

    // The prompt packs' own warning is another alert, which the harness's unhandled route raises.
    const loadAlerts = () => Array.from(container.querySelectorAll('[role="alert"]'))
      .filter((alert) => alert.closest('[data-testid="prompt-pack-warning"]') === null);
    expect(loadAlerts()).toHaveLength(1);
    expect(loadAlerts()[0]?.textContent).not.toBe("");
    expect(container.textContent).not.toContain("Cel Shading");
    const retry = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Retry");
    expect(retry).toBeDefined();

    failing = false;
    await act(async () => { retry!.click(); });
    await flush();
    expect(loadAlerts()).toHaveLength(0);
    expect(container.textContent).toContain("Cel Shading");
    expect(Array.from(container.querySelectorAll("button")).some((button) => button.textContent === "Retry")).toBe(false);
  });

  it("manages tag groups: creates, edits, and deletes with confirmation", async () => {
    const onGroupsChange = vi.fn<(next: TagGroup[]) => void>();
    const reported = () => onGroupsChange.mock.lastCall?.[0] ?? [];
    await act(async () => {
      root.render(
        <AppProviders>
          <TagGroupSelector
            selectedIds={[]}
            onSelectedIdsChange={vi.fn()}
            onGroupsChange={onGroupsChange}
          />
        </AppProviders>,
      );
    });
    await flush();

    // Open management modal
    const manageBtn = container.querySelector(
      '[data-testid="btn-manage-tag-groups"]',
    ) as HTMLButtonElement;
    expect(manageBtn).not.toBeNull();
    await act(async () => {
      manageBtn.click();
    });
    await flush();

    // 1. Verify existing groups rendered in modal
    await vi.waitFor(() =>
      expect(document.body.querySelector('[data-testid="tag-group-item-tg-1"]')).not.toBeNull(),
    );

    // 2. Fill form to create new group
    const nameInput = document.body.querySelector(
      '[data-testid="input-tag-group-name"]',
    ) as HTMLInputElement;
    const tagsInput = document.body.querySelector(
      '[data-testid="input-tag-group-tags"]',
    ) as HTMLTextAreaElement;
    const saveBtn = document.body.querySelector(
      '[data-testid="btn-save-tag-group"]',
    ) as HTMLButtonElement;

    await setInputValue(nameInput, "Cyberpunk Neon");
    await setInputValue(tagsInput, "neon, cyberpunk, glowing lights");

    await act(async () => {
      saveBtn.click();
    });
    await flush();

    expect(
      groups.some(
        (g) => g.name === "Cyberpunk Neon" && g.tags.includes("cyberpunk"),
      ),
    ).toBe(true);
    expect(reported().some((g) => g.name === "Cyberpunk Neon")).toBe(true);

    // 3. Edit existing group tg-1
    const editBtn = document.body.querySelector(
      '[data-testid="btn-edit-tag-group-tg-1"]',
    ) as HTMLButtonElement;
    expect(editBtn).not.toBeNull();
    await act(async () => {
      editBtn.click();
    });
    await flush();

    // Verify form pre-filled with tg-1 data
    expect(nameInput.value).toBe("Cel Shading");
    await setInputValue(nameInput, "Cel Shading Remaster");

    await act(async () => {
      saveBtn.click();
    });
    await flush();

    expect(groups.find((g) => g.id === "tg-1")?.name).toBe(
      "Cel Shading Remaster",
    );
    expect(reported().find((g) => g.id === "tg-1")?.name).toBe(
      "Cel Shading Remaster",
    );

    // 4. Delete existing group tg-1 with confirmation
    const deleteBtn = document.body.querySelector(
      '[data-testid="btn-delete-tag-group-tg-1"]',
    ) as HTMLButtonElement;
    expect(deleteBtn).not.toBeNull();
    await act(async () => {
      deleteBtn.click();
    });
    await flush();
    await vi.waitFor(() =>
      expect(document.body.querySelector('[data-testid="btn-confirm-delete-tag-group"]')).not.toBeNull(),
    );

    // Confirmation modal should be visible
    const confirmDeleteBtn = document.body.querySelector(
      '[data-testid="btn-confirm-delete-tag-group"]',
    ) as HTMLButtonElement;
    expect(confirmDeleteBtn).not.toBeNull();
    expectConfirmLayout(confirmDeleteBtn.closest<HTMLElement>('[role="dialog"]'), { safe: "Cancel", confirm: "Delete", destructive: true });

    // 4a. Simulate delete failure: verify error alert rendered in confirmation modal and modal stays open
    let failDelete = true;
    const defaultFetch = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (failDelete && url.includes("/tag-groups/") && method === "DELETE") {
        return response({ detail: "Database locked or busy" }, 500);
      }
      return defaultFetch ? defaultFetch(input, init) : response(null, 204);
    });

    await act(async () => {
      confirmDeleteBtn.click();
    });
    await flush();

    const deleteErrAlert = document.body.querySelector(
      '[data-testid="delete-tag-group-error"]',
    );
    expect(deleteErrAlert).not.toBeNull();
    expect(deleteErrAlert?.textContent).toContain("Database locked or busy");
    expect(groups.some((g) => g.id === "tg-1")).toBe(true);
    expect(
      document.body.querySelector('[data-testid="btn-confirm-delete-tag-group"]'),
    ).not.toBeNull();

    // 4b. Succeed on retry: verify modal closes and item is removed
    failDelete = false;
    await act(async () => {
      confirmDeleteBtn.click();
    });
    await flush();

    expect(groups.some((g) => g.id === "tg-1")).toBe(false);
    expect(reported().some((g) => g.id === "tg-1")).toBe(false);
  });
});
