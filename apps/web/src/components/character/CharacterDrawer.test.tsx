import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../theme";
import CharacterDrawer from "./CharacterDrawer";
import type { Album, CharacterCard } from "../../api/client";
import { expectConfirmLayout } from "../confirmDialogTestKit";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

let root: Root;
let container: HTMLDivElement;

const sampleCards: CharacterCard[] = [
  {
    id: "char-1",
    name: "Megumin",
    prompt_tags: "1girl, arch mage, crimson eyes, brown hair, witch hat",
    seed: 12345,
    preset: "waifu-v1",
    album_id: "alb-1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "char-2",
    name: "Aqua",
    prompt_tags: "1girl, blue hair, blue eyes, goddess",
    seed: null,
    preset: null,
    album_id: null,
    created_at: "2026-01-02T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
  },
];

let cards: CharacterCard[];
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

async function setInputValue(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  await act(async () => {
    const proto =
      element instanceof HTMLInputElement
        ? HTMLInputElement.prototype
        : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
  });
}

beforeEach(() => {
  cards = [...sampleCards];
  vi.stubEnv("VITE_API_BASE", "https://api.example.test/base");

  fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    const path = url.replace("https://api.example.test/base", "");
    const method = init?.method ?? "GET";

    if (path === "/albums" && method === "GET") {
      return response([
        { id: "alb-1", name: "Explosions", item_count: 5, created_at: "2026-01-01T00:00:00Z" },
      ]);
    }

    if (path === "/characters" && method === "GET") {
      return response([...cards]);
    }

    if (path === "/characters" && method === "POST") {
      const body = JSON.parse(String(init?.body)) as {
        name: string;
        prompt_tags?: string;
        seed?: number | null;
        preset?: string | null;
        album_id?: string | null;
      };
      if (cards.some((c) => c.name.toLowerCase() === body.name.toLowerCase())) {
        return response({ detail: "character card with this name already exists", code: "character_name_conflict" }, 409);
      }
      const newCard: CharacterCard = {
        id: "char-new",
        name: body.name,
        prompt_tags: body.prompt_tags ?? "",
        seed: body.seed ?? null,
        preset: body.preset ?? null,
        album_id: body.album_id ?? null,
        created_at: "2026-01-03T00:00:00Z",
        updated_at: "2026-01-03T00:00:00Z",
      };
      cards = [newCard, ...cards];
      return response(newCard, 201);
    }

    const patchMatch = path.match(/^\/characters\/([^/]+)$/);
    if (patchMatch && method === "PATCH") {
      const id = patchMatch[1];
      const body = JSON.parse(String(init?.body)) as Partial<CharacterCard>;
      const existing = cards.find((c) => c.id === id);
      if (!existing) return response({ detail: "not found" }, 404);
      const updatedCard = { ...existing, ...body, updated_at: "2026-01-04T00:00:00Z" };
      cards = cards.map((c) => (c.id === id ? updatedCard : c));
      return response(updatedCard, 200);
    }

    if (patchMatch && method === "DELETE") {
      const id = patchMatch[1];
      cards = cards.filter((c) => c.id !== id);
      return response(undefined, 204);
    }

    return response({ detail: "not found" }, 404);
  });
  globalThis.fetch = fetchMock;

  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("CharacterDrawer component", () => {
  it("renders selectable cards with tag, model, seed, and album badges", async () => {
    const onToggle = vi.fn();
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <AppProviders>
          <CharacterDrawer
            opened={true}
            onClose={onClose}
            onToggleCharacter={onToggle}
            selectedCharacterIds={["char-1"]}
            initialCharacters={sampleCards}
            albums={[
              {
                id: "alb-1",
                name: "Explosions",
                item_count: 5,
                created_at: "",
                cover: null,
                updated_at: "",
              },
            ]}
          />
        </AppProviders>,
      );
      await flush();
    });

    expect(document.body.textContent).toContain("Megumin");
    expect(document.body.textContent).toContain("Aqua");
    const drawer = document.querySelector<HTMLElement>('[data-testid="character-drawer"]');
    expect(drawer).not.toBeNull();
    expect(drawer?.querySelector<HTMLButtonElement>('button[aria-label="Close"]')).not.toBeNull();
    const selectedToggle = drawer?.querySelector<HTMLButtonElement>(
      '[data-testid="character-toggle-char-1"]',
    );
    const unselectedToggle = drawer?.querySelector<HTMLButtonElement>(
      '[data-testid="character-toggle-char-2"]',
    );
    expect(selectedToggle?.getAttribute("aria-pressed")).toBe("true");
    expect(unselectedToggle?.getAttribute("aria-pressed")).toBe("false");
    expect(selectedToggle?.classList.contains("character-drawer__toggle")).toBe(true);
    expect(unselectedToggle?.classList.contains("character-drawer__toggle")).toBe(true);
    expect(selectedToggle?.getAttribute("data-variant")).toBe("subtle");
    expect(unselectedToggle?.getAttribute("data-variant")).toBe("subtle");
    expect(drawer?.querySelector<HTMLElement>('[data-testid="character-card-char-1"]')?.style.borderColor)
      .toBe("var(--mantine-color-pink-5)");
    expect(document.body.textContent).toContain("Seed: 12345");
    expect(document.body.textContent).toContain("Model: waifu-v1");
    expect(document.body.textContent).toContain("Album: Explosions");
    expect(document.body.textContent).toContain("1girl, arch mage, crimson eyes, brown hair, witch hat");
  });

  async function renderBoundCardWithAlbums(listed: Album[]) {
    await act(async () => {
      root.render(
        <AppProviders>
          <CharacterDrawer
            opened={true}
            onClose={vi.fn()}
            onToggleCharacter={vi.fn()}
            selectedCharacterIds={[]}
            initialCharacters={[sampleCards[0]!]}
            albums={listed}
          />
        </AppProviders>,
      );
      await flush();
    });
    return document.querySelector<HTMLElement>('[data-testid="character-card-char-1"]');
  }

  const elsewhere: Album = { id: "alb-other", name: "Elsewhere", item_count: 0, created_at: "", cover: null, updated_at: "" };

  function albumReads(): number {
    return fetchMock.mock.calls.filter(([input, init]) => String(input).endsWith("/albums") && (init?.method ?? "GET") === "GET").length;
  }

  function serveAlbums(serve: () => Response | Promise<Response>) {
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => (
      String(input).endsWith("/albums") && (init?.method ?? "GET") === "GET" ? serve() : base(input, init)
    ));
  }

  it("reads the albums once more for a card bound to an album the loaded list lacks, and names an album made since", async () => {
    // The default albums answer lists alb-1, as if it was made in another tab after the list was read.
    const card = await renderBoundCardWithAlbums([elsewhere]);

    expect(albumReads()).toBe(1);
    expect(card?.textContent).toContain("Album: Explosions");
  });

  it("shows a card as unbound only when the albums read again still lack its album, and reads them once", async () => {
    serveAlbums(() => response([elsewhere]));

    const card = await renderBoundCardWithAlbums([elsewhere]);

    expect(albumReads()).toBe(1);
    expect(card?.textContent).toContain("Album: none");
    expect(card?.textContent).not.toContain("alb-1");
  });

  it("keeps showing the id when the albums cannot be read again", async () => {
    serveAlbums(() => response({ detail: "unavailable" }, 503));

    const card = await renderBoundCardWithAlbums([elsewhere]);

    expect(albumReads()).toBe(1);
    expect(card?.textContent).toContain("Album: alb-1");
  });

  it("keeps the drawer open after a toggle and offers Clear selection and model/seed action", async () => {
    const onToggle = vi.fn();
    const onClear = vi.fn();
    const onUse = vi.fn();
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <AppProviders>
          <CharacterDrawer
            opened={true}
            onClose={onClose}
            onToggleCharacter={onToggle}
            onClearSelection={onClear}
            onUseModelAndSeed={onUse}
            selectedCharacterIds={["char-1"]}
            initialCharacters={sampleCards}
          />
        </AppProviders>,
      );
      await flush();
    });

    const toggleButton = document.querySelector(
      '[data-testid="character-toggle-char-1"]',
    ) as HTMLButtonElement | null;
    expect(toggleButton).not.toBeNull();

    await act(async () => {
      toggleButton?.click();
      await flush();
    });

    expect(onToggle).toHaveBeenCalledWith("char-1");
    expect(onClose).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="character-drawer"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="character-selection-count"]')?.textContent).toBe("1 selected");
    const clearButton = document.querySelector<HTMLButtonElement>('[data-testid="btn-clear-character-selection"]');
    expect(clearButton?.textContent).toBe("Clear selection");
    await act(async () => {
      clearButton?.click();
      await flush();
    });
    expect(onClear).toHaveBeenCalledOnce();

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="btn-use-model-seed-char-1"]')?.click();
      await flush();
    });
    expect(onUse).toHaveBeenCalledWith(expect.objectContaining({ id: "char-1", name: "Megumin" }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("creates a new character card via modal and updates list, starting from the Prompt without its count tags", async () => {
    const onApply = vi.fn();
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <AppProviders>
          <CharacterDrawer
            opened={true}
            onClose={onClose}
            onUseModelAndSeed={onApply}
            currentPrompt="1girl, cat ears, maid"
            currentSeed="999"
          />
        </AppProviders>,
      );
      await flush();
    });

    const openCreateBtn = document.querySelector(
      '[data-testid="btn-create-character"]',
    ) as HTMLButtonElement;
    expect(openCreateBtn).not.toBeNull();

    await act(async () => {
      openCreateBtn.click();
      await flush();
    });

    // Form inputs should be visible and prefilled
    const nameInput = document.querySelector(
      '[data-testid="input-character-name"]',
    ) as HTMLInputElement;
    const promptInput = document.querySelector(
      '[data-testid="input-character-prompt"]',
    ) as HTMLTextAreaElement;
    const seedInput = document.querySelector(
      '[data-testid="input-character-seed"]',
    ) as HTMLInputElement;
    const saveBtn = document.querySelector(
      '[data-testid="btn-save-character"]',
    ) as HTMLButtonElement;

    expect(nameInput).not.toBeNull();
    expect(promptInput.value).toBe("cat ears, maid");
    expect(document.body.textContent).toContain("Starts from the Prompt, without its count tags and {characters}.");
    expect(seedInput.value).toBe("999");

    // Enter name
    await setInputValue(nameInput, "Karyl");

    // Save
    await act(async () => {
      saveBtn.click();
      await flush();
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example.test/base/characters",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          name: "Karyl",
          prompt_tags: "cat ears, maid",
          seed: 999,
          preset: null,
          album_id: null,
        }),
      }),
    );

    // New card should now appear in the list
    expect(document.body.textContent).toContain("Karyl");
  });

  it("hints appearance tags without a count tag so cards can be combined", async () => {
    await act(async () => {
      root.render(
        <AppProviders>
          <CharacterDrawer
            opened={true}
            onClose={vi.fn()}
            onUseModelAndSeed={vi.fn()}
          />
        </AppProviders>,
      );
      await flush();
    });

    await act(async () => {
      (document.querySelector('[data-testid="btn-create-character"]') as HTMLButtonElement).click();
      await flush();
    });

    const promptInput = document.querySelector(
      '[data-testid="input-character-prompt"]',
    ) as HTMLTextAreaElement;
    expect(promptInput.value).toBe("");
    expect(promptInput.placeholder).toContain("blue hair");
    expect(promptInput.placeholder).not.toContain("1girl");
  });

  it("validates empty name, 65-character names, and surfaces 409 duplicate errors", async () => {
    await act(async () => {
      root.render(
        <AppProviders>
          <CharacterDrawer
            opened={true}
            onClose={vi.fn()}
            onUseModelAndSeed={vi.fn()}
          />
        </AppProviders>,
      );
      await flush();
    });

    const openCreateBtn = document.querySelector(
      '[data-testid="btn-create-character"]',
    ) as HTMLButtonElement;
    await act(async () => {
      openCreateBtn.click();
      await flush();
    });

    const saveBtn = document.querySelector(
      '[data-testid="btn-save-character"]',
    ) as HTMLButtonElement;

    // 1. Submit empty name
    await act(async () => {
      saveBtn.click();
      await flush();
    });
    expect(document.body.textContent).toContain("Character card name must be 1 to 64 characters");

    const nameInput = document.querySelector(
      '[data-testid="input-character-name"]',
    ) as HTMLInputElement;

    // 2. Submit name with 65 codepoints
    await setInputValue(nameInput, "A".repeat(65));
    await act(async () => {
      saveBtn.click();
      await flush();
    });
    expect(document.body.textContent).toContain("Character card name must be 1 to 64 characters");

    // 3. Submit duplicate name "Megumin"
    await setInputValue(nameInput, "Megumin");
    await act(async () => {
      saveBtn.click();
      await flush();
    });
    expect(document.body.textContent).toContain("character card with this name already exists");
    expect(document.querySelector('[data-testid="character-modal-error"]')?.getAttribute("role")).toBe("alert");
  });

  it("validates seed input in modal rejecting negative numbers, non-integers, decimals, and values above MAX_SAFE_INTEGER", async () => {
    await act(async () => {
      root.render(
        <AppProviders>
          <CharacterDrawer
            opened={true}
            onClose={vi.fn()}
            onUseModelAndSeed={vi.fn()}
          />
        </AppProviders>,
      );
      await flush();
    });

    const openCreateBtn = document.querySelector(
      '[data-testid="btn-create-character"]',
    ) as HTMLButtonElement;
    await act(async () => {
      openCreateBtn.click();
      await flush();
    });

    const nameInput = document.querySelector(
      '[data-testid="input-character-name"]',
    ) as HTMLInputElement;
    const seedInput = document.querySelector(
      '[data-testid="input-character-seed"]',
    ) as HTMLInputElement;
    const saveBtn = document.querySelector(
      '[data-testid="btn-save-character"]',
    ) as HTMLButtonElement;

    await setInputValue(nameInput, "Yunyun");

    // 1. Negative integer
    await setInputValue(seedInput, "-5");
    await act(async () => {
      saveBtn.click();
      await flush();
    });
    expect(document.body.textContent).toContain("Seed must be a non-negative integer.");

    // 2. Decimal value "1.5"
    await setInputValue(seedInput, "1.5");
    await act(async () => {
      saveBtn.click();
      await flush();
    });
    expect(document.body.textContent).toContain("Seed must be a non-negative integer.");

    // 3. String "abc"
    await setInputValue(seedInput, "abc");
    await act(async () => {
      saveBtn.click();
      await flush();
    });
    expect(document.body.textContent).toContain("Seed must be a non-negative integer.");

    // 4. Value exceeding Number.MAX_SAFE_INTEGER
    await setInputValue(seedInput, "9007199254740992");
    await act(async () => {
      saveBtn.click();
      await flush();
    });
    expect(document.body.textContent).toContain("Seed must not exceed 9007199254740991.");
  });

  it("edits an existing character card and sends PATCH with callback notification", async () => {
    const onUpdated = vi.fn();
    await act(async () => {
      root.render(
        <AppProviders>
          <CharacterDrawer
            opened={true}
            onClose={vi.fn()}
            onUseModelAndSeed={vi.fn()}
            onCharacterUpdated={onUpdated}
          />
        </AppProviders>,
      );
      await flush();
    });

    const editBtn = document.querySelector(
      '[data-testid="btn-edit-character-char-1"]',
    ) as HTMLButtonElement;
    await act(async () => {
      editBtn.click();
      await flush();
    });

    const nameInput = document.querySelector(
      '[data-testid="input-character-name"]',
    ) as HTMLInputElement;
    expect(nameInput.value).toBe("Megumin");
    expect(document.body.textContent).not.toContain("Starts from the Prompt");

    await setInputValue(nameInput, "Megumin (Crimson)");

    const saveBtn = document.querySelector(
      '[data-testid="btn-save-character"]',
    ) as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
      await flush();
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example.test/base/characters/char-1",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({
          name: "Megumin (Crimson)",
          prompt_tags: "1girl, arch mage, crimson eyes, brown hair, witch hat",
          seed: 12345,
          preset: "waifu-v1",
          album_id: "alb-1",
        }),
      }),
    );
    expect(onUpdated).toHaveBeenCalledWith(
      expect.objectContaining({ id: "char-1", name: "Megumin (Crimson)" }),
    );
  });

  it("deletes a character card after confirmation and notifies callback", async () => {
    const onDeleted = vi.fn();
    await act(async () => {
      root.render(
        <AppProviders>
          <CharacterDrawer
            opened={true}
            onClose={vi.fn()}
            onUseModelAndSeed={vi.fn()}
            onCharacterDeleted={onDeleted}
          />
        </AppProviders>,
      );
      await flush();
    });

    const deleteBtn = document.querySelector(
      '[data-testid="btn-delete-character-char-1"]',
    ) as HTMLButtonElement;
    await act(async () => {
      deleteBtn.click();
      await flush();
    });

    expect(document.body.textContent).toContain("Delete the character “Megumin”?");

    const confirmBtn = document.querySelector(
      '[data-testid="btn-confirm-delete-character"]',
    ) as HTMLButtonElement;
    await act(async () => {
      confirmBtn.click();
      await flush();
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example.test/base/characters/char-1",
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(document.querySelector('[data-testid="character-card-char-1"]')).toBeNull();
    expect(onDeleted).toHaveBeenCalledWith("char-1");
  });

  it("announces a failed delete as an alert and keeps the card", async () => {
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      init?.method === "DELETE"
        ? new Response(JSON.stringify({ detail: "boom while deleting" }), { status: 500, headers: { "Content-Type": "application/json" } })
        : original(input, init));
    await act(async () => {
      root.render(
        <AppProviders>
          <CharacterDrawer opened={true} onClose={vi.fn()} onUseModelAndSeed={vi.fn()} onCharacterDeleted={vi.fn()} />
        </AppProviders>,
      );
      await flush();
    });
    await act(async () => {
      (document.querySelector('[data-testid="btn-delete-character-char-1"]') as HTMLButtonElement).click();
      await flush();
    });
    expectConfirmLayout(document.querySelector<HTMLElement>('[data-testid="btn-confirm-delete-character"]')!.closest<HTMLElement>('[role="dialog"]'), { safe: "Cancel", confirm: "Delete", destructive: true });
    await act(async () => {
      (document.querySelector('[data-testid="btn-confirm-delete-character"]') as HTMLButtonElement).click();
      await flush();
    });

    const alert = [...document.querySelectorAll('[role="alert"]')].find((element) => element.textContent?.includes("boom while deleting"));
    expect(alert).not.toBeUndefined();
    expect(document.querySelector('[data-testid="character-card-char-1"]')).not.toBeNull();
  });

  it("displays error with retry button when list fetching fails", async () => {
    fetchMock.mockImplementationOnce(async () => {
      return response({ detail: "Database lock error" }, 500);
    });

    await act(async () => {
      root.render(
        <AppProviders>
          <CharacterDrawer
            opened={true}
            onClose={vi.fn()}
            onUseModelAndSeed={vi.fn()}
          />
        </AppProviders>,
      );
      await flush();
    });

    expect(document.querySelector('[data-testid="character-drawer-error"]')).not.toBeNull();
    expect(document.body.textContent).toContain("Database lock error");
    expect(document.querySelector('[data-testid="character-drawer-error"]')?.getAttribute("role")).toBe("alert");
    expect(document.body.textContent).not.toContain("No characters yet.");

    // Click retry
    const retryBtn = document.querySelector(
      '[data-testid="btn-retry-characters"]',
    ) as HTMLButtonElement;
    expect(retryBtn).not.toBeNull();

    await act(async () => {
      retryBtn.click();
      await flush();
    });

    expect(document.querySelector('[data-testid="character-drawer-error"]')).toBeNull();
    expect(document.body.textContent).toContain("Megumin");
  });

  it("displays empty state when character list is empty", async () => {
    cards = [];

    await act(async () => {
      root.render(
        <AppProviders>
          <CharacterDrawer
            opened={true}
            onClose={vi.fn()}
            onUseModelAndSeed={vi.fn()}
          />
        </AppProviders>,
      );
      await flush();
    });

    expect(document.body.textContent).toContain("No characters yet.");
  });

  it("shows the palette in the create and edit modals and writes its clicks to the card's tags field", async () => {
    const onUpdated = vi.fn();
    await act(async () => {
      root.render(
        <AppProviders>
          <CharacterDrawer
            opened={true}
            onClose={vi.fn()}
            initialCharacters={sampleCards}
            onCharacterUpdated={onUpdated}
            currentPrompt="1girl, cat ears"
          />
        </AppProviders>,
      );
      await flush();
    });
    const click = async (testId: string) => {
      await act(async () => {
        document.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!.click();
        await flush();
      });
    };
    const tagsField = () => document.querySelector<HTMLTextAreaElement>('[data-testid="input-character-prompt"]')!;

    await click("btn-create-character");
    const modal = document.querySelector<HTMLElement>('[data-testid="character-modal"]')!;
    expect(modal.querySelector('[data-testid="character-palette"] [data-testid="moe-palette"]')).not.toBeNull();
    expect(modal.querySelector('[data-testid="moe-filter"]')).not.toBeNull();
    await click("tag-btn-white-hair");
    expect(tagsField().value).toBe("cat ears, white hair");
    await click("tag-btn-pink-hair");
    expect(tagsField().value).toBe("cat ears, pink hair");
    expect(document.querySelector('[data-testid="selected-pink-hair"]')).not.toBeNull();
    await click("selected-pink-hair");
    expect(tagsField().value).toBe("cat ears");
    await click("tag-btn-pink-hair");
    await setInputValue(document.querySelector<HTMLInputElement>('[data-testid="input-character-name"]')!, "Karyl");
    await click("btn-save-character");
    const created = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(created?.[1]?.body)).prompt_tags).toBe("cat ears, pink hair");

    await click("btn-edit-character-char-2");
    expect(document.querySelector('[data-testid="character-modal"] [data-testid="moe-palette"]')).not.toBeNull();
    expect(tagsField().value).toBe("1girl, blue hair, blue eyes, goddess");
    await click("tag-btn-white-hair");
    expect(tagsField().value).toBe("1girl, white hair, blue eyes, goddess");
    await click("btn-save-character");
    const patched = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(JSON.parse(String(patched?.[1]?.body)).prompt_tags).toBe("1girl, white hair, blue eyes, goddess");
    expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({ id: "char-2", prompt_tags: "1girl, white hair, blue eyes, goddess" }));
  });

  it("keeps a saved card's tags that the palette no longer offers through load, edit and save, in the tags field where they can be removed", async () => {
    // Tags the palette used to offer: a hat, messy hair, a collar, eye states, a mask and a very long braid.
    const stored = "1girl, silver hair, messy hair, (witch hat:1.2), collar, empty eyes, surgical mask, very long braid";
    const legacy: CharacterCard = { ...sampleCards[0]!, id: "char-legacy", name: "Legacy", prompt_tags: stored };
    cards = [legacy];
    const onUpdated = vi.fn();
    await act(async () => {
      root.render(
        <AppProviders>
          <CharacterDrawer opened={true} onClose={vi.fn()} initialCharacters={[legacy]} onCharacterUpdated={onUpdated} />
        </AppProviders>,
      );
      await flush();
    });
    const click = async (testId: string) => {
      await act(async () => {
        document.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!.click();
        await flush();
      });
    };
    const tagsField = () => document.querySelector<HTMLTextAreaElement>('[data-testid="input-character-prompt"]')!;
    const patches = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH")
      .map(([, init]) => JSON.parse(String(init?.body)).prompt_tags as string);

    // Load: the card lists every stored tag, and the editor shows them unchanged.
    expect(document.querySelector('[data-testid="character-tags-char-legacy"]')?.textContent).toBe(stored);
    await click("btn-edit-character-char-legacy");
    expect(tagsField().value).toBe(stored);
    // Only a tag the palette offers is a chip; the others stay as typed text in the tags field.
    expect(Array.from(document.querySelectorAll('[data-testid^="selected-"]'), (chip) => chip.getAttribute("data-testid")))
      .toEqual(["selected-silver-hair"]);

    // Edit with the palette: the exclusive colour is replaced in place and every other tag stays where it was.
    await click("tag-btn-white-hair");
    const edited = "1girl, white hair, messy hair, (witch hat:1.2), collar, empty eyes, surgical mask, very long braid";
    expect(tagsField().value).toBe(edited);
    await click("btn-save-character");
    expect(patches()).toEqual([edited]);
    expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({ id: "char-legacy", prompt_tags: edited }));

    // Saving again without touching the palette keeps them too, and the user can still remove one by hand.
    await click("btn-edit-character-char-legacy");
    expect(tagsField().value).toBe(edited);
    await click("btn-save-character");
    expect(patches().at(-1)).toBe(edited);
    await click("btn-edit-character-char-legacy");
    await setInputValue(tagsField(), edited.replace(" collar,", ""));
    await click("btn-save-character");
    expect(patches().at(-1)).toBe("1girl, white hair, messy hair, (witch hat:1.2), empty eyes, surgical mask, very long braid");
  });

  it("offers an unsaved character in the picker only while a slot is free", async () => {
    const onAddDraft = vi.fn();
    const render = async (selected: string[]) => {
      await act(async () => {
        root.render(
          <AppProviders>
            <CharacterDrawer
              opened={true}
              onClose={vi.fn()}
              initialCharacters={sampleCards}
              selectedCharacterIds={selected}
              onAddDraft={onAddDraft}
            />
          </AppProviders>,
        );
        await flush();
      });
    };
    await render(["char-1"]);
    const entry = () => document.querySelector<HTMLButtonElement>('[data-testid="btn-add-draft-character"]')!;
    expect(entry().textContent).toBe("Unsaved character");
    await act(async () => { entry().click(); await flush(); });
    expect(onAddDraft).toHaveBeenCalledOnce();
    await render(["char-1", "char-2"]);
    expect(entry().disabled).toBe(true);
  });

  it("edits an unsaved character with the palette, keeps its name optional and leaves out seed, model and album", async () => {
    const draft: CharacterCard = { ...sampleCards[1]!, id: "draft-1", name: "", prompt_tags: "cat ears", seed: null, preset: null, album_id: null };
    const onDraftChange = vi.fn();
    const onDraftEditorClose = vi.fn();
    await act(async () => {
      root.render(
        <AppProviders>
          <CharacterDrawer
            opened={false}
            onClose={vi.fn()}
            initialCharacters={sampleCards}
            draftToEdit={draft}
            onDraftChange={onDraftChange}
            onDraftEditorClose={onDraftEditorClose}
          />
        </AppProviders>,
      );
      await flush();
    });
    const modal = document.querySelector<HTMLElement>('[data-testid="character-modal"]')!;
    expect(modal.textContent).toContain("Unsaved character");
    expect(modal.textContent).toContain("Optional until you save it as a card.");
    const nameInput = modal.querySelector<HTMLInputElement>('[data-testid="input-character-name"]')!;
    expect(nameInput.required).toBe(false);
    expect(nameInput.placeholder).toBe("Unsaved character");
    for (const testId of ["input-character-seed", "input-character-preset", "input-character-album"]) {
      expect(modal.querySelector(`[data-testid="${testId}"]`), testId).toBeNull();
    }
    await act(async () => { modal.querySelector<HTMLButtonElement>('[data-testid="tag-btn-white-hair"]')!.click(); await flush(); });
    expect(modal.querySelector<HTMLTextAreaElement>('[data-testid="input-character-prompt"]')?.value).toBe("cat ears, white hair");

    await setInputValue(nameInput, "x".repeat(65));
    await act(async () => { modal.querySelector<HTMLButtonElement>('[data-testid="btn-apply-draft"]')!.click(); await flush(); });
    expect(modal.querySelector('[role="alert"]')?.textContent).toBe("Character name must be at most 64 characters.");
    expect(onDraftChange).not.toHaveBeenCalled();

    await setInputValue(nameInput, "");
    await act(async () => { modal.querySelector<HTMLButtonElement>('[data-testid="btn-apply-draft"]')!.click(); await flush(); });
    expect(onDraftChange).toHaveBeenCalledWith({ ...draft, name: "", prompt_tags: "cat ears, white hair" });
    expect(onDraftEditorClose).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });

  it("saves an unsaved character as a card with the create rules and hands the card to its slot", async () => {
    const draft: CharacterCard = { ...sampleCards[1]!, id: "draft-1", name: "", prompt_tags: "pink hair", seed: null, preset: null, album_id: null };
    const onDraftSaved = vi.fn();
    const onDraftEditorClose = vi.fn();
    await act(async () => {
      root.render(
        <AppProviders>
          <CharacterDrawer
            opened={false}
            onClose={vi.fn()}
            initialCharacters={sampleCards}
            draftToEdit={draft}
            onDraftSaved={onDraftSaved}
            onDraftEditorClose={onDraftEditorClose}
          />
        </AppProviders>,
      );
      await flush();
    });
    const modal = document.querySelector<HTMLElement>('[data-testid="character-modal"]')!;
    const save = async () => {
      await act(async () => { modal.querySelector<HTMLButtonElement>('[data-testid="btn-save-draft-as-card"]')!.click(); await flush(); });
    };
    await save();
    expect(modal.querySelector('[role="alert"]')?.textContent).toBe("Character card name must be 1 to 64 characters.");
    await setInputValue(modal.querySelector<HTMLInputElement>('[data-testid="input-character-name"]')!, "aqua");
    await save();
    expect(modal.querySelector('[role="alert"]')?.textContent).toBe("character card with this name already exists");
    expect(onDraftSaved).not.toHaveBeenCalled();

    await setInputValue(modal.querySelector<HTMLInputElement>('[data-testid="input-character-name"]')!, "Mio");
    await save();
    const posted = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST").at(-1);
    expect(JSON.parse(String(posted?.[1]?.body))).toEqual({ name: "Mio", prompt_tags: "pink hair", seed: null, preset: null, album_id: null });
    expect(onDraftSaved).toHaveBeenCalledWith("draft-1", expect.objectContaining({ id: "char-new", name: "Mio", prompt_tags: "pink hair" }));
    expect(onDraftEditorClose).toHaveBeenCalledOnce();
    expect(document.querySelector('[data-testid="input-character-name"]')).toBeNull();
  });
});
