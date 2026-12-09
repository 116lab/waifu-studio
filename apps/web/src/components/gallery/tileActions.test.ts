import { describe, expect, it, vi } from "vitest";
import { makeAlbumItem, makeJob, makeJobImage } from "../../test-factories";
import type { Job } from "../../api/client";
import { createTileActions, tileMenu, trashLabel, type TileActionsContext } from "./tileActions";

// A translation that names the key and its count, so a label says which message it is.
const t = ((key: string, params?: { count?: number }) => params?.count === undefined ? key : `${key}:${params.count}`) as TileActionsContext["t"];

function context(overrides: Partial<TileActionsContext> = {}): TileActionsContext {
  return {
    t, busy: false, isTrashView: false, selectedKeys: new Set(), currentKeys: ["job:a", "job:b"], tileOrder: ["job:a", "job:b"],
    jobsById: new Map(), jobImageCounts: new Map(), gridElement: { current: null },
    marks: { isPending: () => false, isFavorite: (_job, _index, listed) => listed ?? false },
    selectableJob: job => job.state !== "queued" && job.state !== "running",
    changeSelection: vi.fn(), runTileAction: vi.fn(), tileFavorite: vi.fn(async () => {}), openTilePicker: vi.fn(), openFavoritePicker: vi.fn(),
    restoreJobs: vi.fn(async () => {}), moveJobsToTrash: vi.fn(async () => {}), removeAlbumImages: vi.fn(async () => {}),
    unfavoriteImages: vi.fn(async () => {}), setConfirmation: vi.fn(),
    ...overrides,
  };
}

const keys = (actions: { key: string }[]) => actions.map(action => action.key);
const press = (actions: { key: string; onClick: () => void }[], key: string) => actions.find(action => action.key === key)!.onClick();
const regenerable = (overrides: Partial<Job> = {}) => makeJob({ id: "a", images: [makeJobImage(0)], settings: { mode: "txt2img" } as unknown as Job["settings"], ...overrides });

describe("trashLabel", () => {
  it("names the images of a job with several, else the tile that acts on its whole job", () => {
    expect(trashLabel(t, 2, true)).toBe("gallery.tile.menu.moveJobImages:2");
    expect(trashLabel(t, 3, true)).toBe("gallery.tile.menu.moveJobImages:3");
    expect(trashLabel(t, 3, false)).toBe("gallery.tile.menu.moveJobImages:3");
    expect(trashLabel(t, 1, true)).toBe("gallery.tile.menu.moveJob");
    expect(trashLabel(t, undefined, true)).toBe("gallery.tile.menu.moveJob");
    expect(trashLabel(t, 1, false)).toBe("gallery.selection.moveToTrash");
  });
});

describe("tileMenu", () => {
  it("offers Select or Deselect by the selection, only where the tile can be selected, then Open", () => {
    const base = context();
    expect(tileMenu(base, "job:a", vi.fn()).map(action => action.label)).toEqual(["gallery.tile.menu.select", "gallery.tile.menu.open"]);
    expect(tileMenu(context({ selectedKeys: new Set(["job:a"]) }), "job:a", vi.fn())[0]!.label).toBe("gallery.tile.menu.deselect");
    expect(keys(tileMenu(base, null, vi.fn()))).toEqual(["open"]);
  });

  it("selects with the view's keys and no range, and opens through the callback", () => {
    const changeSelection = vi.fn();
    const open = vi.fn();
    const actions = tileMenu(context({ changeSelection }), "job:b", open);
    press(actions, "select");
    press(actions, "open");
    expect(changeSelection).toHaveBeenCalledWith("job:b", ["job:a", "job:b"], { shiftKey: false });
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("starts the quick actions with a divider, and disables everything but Open's own flag while busy", () => {
    const quick = [{ key: "x", label: "X", onClick: vi.fn() }, { key: "y", label: "Y", onClick: vi.fn(), disabled: true }];
    const idle = tileMenu(context(), "job:a", vi.fn(), true, quick);
    expect(idle.map(action => [action.key, action.disabled === true, action.divider === true])).toEqual([
      ["select", false, false], ["open", true, false], ["x", false, true], ["y", true, false],
    ]);
    const busy = tileMenu(context({ busy: true }), "job:a", vi.fn(), false, quick);
    expect(busy.map(action => [action.key, action.disabled === true])).toEqual([["select", true], ["open", false], ["x", true], ["y", true]]);
  });
});

describe("a job tile's quick actions", () => {
  it("lists Add to album, the favorite, Regenerate and Move to trash for a settled job that can be regenerated", () => {
    const onRegenerate = vi.fn();
    const { jobQuickActions } = createTileActions(context({ onRegenerate }));
    const actions = jobQuickActions(regenerable(), "job:a");
    expect(keys(actions)).toEqual(["add", "favorite", "regenerate", "trash"]);
    expect(actions.find(action => action.key === "trash")).toMatchObject({ label: "gallery.selection.moveToTrash", danger: true });
    press(actions, "regenerate");
    expect(onRegenerate).toHaveBeenCalledTimes(1);
  });

  it("leaves Regenerate out without a listener or for a job that cannot be regenerated", () => {
    expect(keys(createTileActions(context()).jobQuickActions(regenerable(), "job:a"))).not.toContain("regenerate");
    expect(keys(createTileActions(context({ onRegenerate: vi.fn() })).jobQuickActions(regenerable({ settings: null }), "job:a"))).not.toContain("regenerate");
  });

  it("gives a queued or running job nothing, and a job of no image no Add to album", () => {
    const { jobQuickActions } = createTileActions(context());
    expect(jobQuickActions(makeJob({ id: "a", state: "running" }), "job:a")).toEqual([]);
    expect(keys(jobQuickActions(makeJob({ id: "a", state: "failed", images: [] }), "job:a"))).toEqual(["trash"]);
  });

  it("opens the tile's picker for a job of one image and the Favorites picker, with the images it offers, for several", () => {
    const openTilePicker = vi.fn();
    const openFavoritePicker = vi.fn();
    const { jobQuickActions } = createTileActions(context({ openTilePicker, openFavoritePicker }));
    const job = regenerable({ images: [makeJobImage(0), makeJobImage(1)] });
    const actions = jobQuickActions(job, "job:a");
    press(actions, "add");
    expect(openTilePicker).toHaveBeenCalledWith(job, [0, 1], { key: "job:a", order: ["job:a", "job:b"] });
    expect(actions.find(action => action.key === "favorite")!.label).toBe("gallery.tile.menu.favorites");
    press(actions, "favorite");
    expect(openFavoritePicker).toHaveBeenCalledWith({
      jobId: "a", fromTile: { key: "job:a", order: ["job:a", "job:b"] },
      images: [{ index: 0, thumbnailUrl: job.images[0]!.thumbnail_url, favorite: false }, { index: 1, thumbnailUrl: job.images[1]!.thumbnail_url, favorite: false }],
    });
  });

  it("toggles the mark of a job of one image through the tile, and is unavailable while that change is under way", () => {
    const tileFavorite = vi.fn(async () => {});
    const runTileAction = vi.fn((_from, action: () => Promise<void>) => { void action(); });
    const marked = regenerable({ images: [makeJobImage(0, { favorite: true })] });
    const { jobQuickActions } = createTileActions(context({ tileFavorite, runTileAction }));
    const entry = jobQuickActions(marked, "job:a").find(action => action.key === "favorite")!;
    expect(entry.label).toBe("gallery.tile.menu.unfavorite");
    entry.onClick();
    expect(tileFavorite).toHaveBeenCalledWith({ jobId: "a", imageIndex: 0 }, false);
    const pending = createTileActions(context({ marks: { isPending: () => true, isFavorite: () => false } })).jobQuickActions(regenerable(), "job:a");
    expect(pending.find(action => action.key === "favorite")!.disabled).toBe(true);
  });

  it("in Trash offers Restore, a favorite only to unmark and Delete permanently, which asks first", () => {
    const setConfirmation = vi.fn();
    const restoreJobs = vi.fn(async () => {});
    const runTileAction = vi.fn((_from, action: () => Promise<void>) => { void action(); });
    const { jobQuickActions } = createTileActions(context({ isTrashView: true, setConfirmation, restoreJobs, runTileAction }));
    const unmarked = regenerable({ trashed_at: "2026-01-02T00:00:00Z" });
    expect(keys(jobQuickActions(unmarked, "job:a"))).toEqual(["restore", "delete"]);
    const marked = regenerable({ trashed_at: "2026-01-02T00:00:00Z", images: [makeJobImage(0, { favorite: true })] });
    const actions = jobQuickActions(marked, "job:a");
    expect(keys(actions)).toEqual(["restore", "favorite", "delete"]);
    press(actions, "restore");
    expect(restoreJobs).toHaveBeenCalledWith(["a"], { keepSelection: true });
    press(actions, "delete");
    expect(setConfirmation).toHaveBeenCalledWith({ kind: "permanent", ids: ["a"], count: 1, fromTile: { key: "job:a", order: ["job:a", "job:b"] } });
    expect(actions.find(action => action.key === "delete")!.danger).toBe(true);
  });
});

describe("an image tile's quick actions", () => {
  it("in an album removes the image from it, marks it and moves its job to the trash, naming the images the job is known to have", () => {
    const removeAlbumImages = vi.fn(async () => {});
    const moveJobsToTrash = vi.fn(async () => {});
    const runTileAction = vi.fn((_from, action: () => Promise<void>) => { void action(); });
    const item = makeAlbumItem({ job_id: "old", image_index: 2 });
    const { albumItemQuickActions } = createTileActions(context({ removeAlbumImages, moveJobsToTrash, runTileAction, jobImageCounts: new Map([["old", 4]]) }));
    const actions = albumItemQuickActions(item);
    expect(keys(actions)).toEqual(["remove", "favorite", "trash"]);
    expect(actions.find(action => action.key === "trash")!.label).toBe("gallery.tile.menu.moveJobImages:4");
    press(actions, "remove");
    press(actions, "trash");
    expect(removeAlbumImages).toHaveBeenCalledWith([item], { keepSelection: true });
    expect(moveJobsToTrash).toHaveBeenCalledWith(["old"], { keepSelection: true });
  });

  it("in Unfiled adds to an album only for a job the view holds, and takes the mark from the job's image", () => {
    const job = regenerable({ images: [makeJobImage(0, { favorite: true })] });
    const withJob = createTileActions(context({ jobsById: new Map([["a", job]]) })).unfiledQuickActions({ jobId: "a", imageIndex: 0 });
    expect(keys(withJob)).toEqual(["add", "favorite", "trash"]);
    expect(withJob[1]!.label).toBe("gallery.tile.menu.unfavorite");
    expect(withJob[2]!.label).toBe("gallery.tile.menu.moveJob");
    expect(keys(createTileActions(context()).unfiledQuickActions({ jobId: "gone", imageIndex: 0 }))).toEqual(["favorite", "trash"]);
  });

  it("in Favorites unmarks, adds to an album through a picker for that one image and moves the job to the trash", () => {
    const unfavoriteImages = vi.fn(async () => {});
    const openTilePicker = vi.fn();
    const runTileAction = vi.fn((_from, action: () => Promise<void>) => { void action(); });
    const item = { ...makeAlbumItem({ job_id: "old", image_index: 1 }), favorited_at: "2026-01-01" };
    const actions = createTileActions(context({ unfavoriteImages, openTilePicker, runTileAction })).favoriteQuickActions(item);
    expect(keys(actions)).toEqual(["favorite", "add", "trash"]);
    press(actions, "favorite");
    press(actions, "add");
    expect(unfavoriteImages).toHaveBeenCalledWith([item], { keepSelection: true });
    expect(openTilePicker).toHaveBeenCalledWith({ id: "old", images: [{ index: 1, thumbnail_url: item.thumbnail_url }] }, [1], { key: "image:old:1", order: ["job:a", "job:b"] });
  });
});
