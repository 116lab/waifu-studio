import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FavoriteItem } from "../api/client";
import { favoriteOrder, useFavoriteMarks, withFavorite } from "./gallery/useGalleryFavorites";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

function item(jobId: string, favoritedAt: string, imageIndex = 0): FavoriteItem {
  const url = `/jobs/${jobId}/images/${imageIndex}`;
  return { job_id: jobId, image_index: imageIndex, url, thumbnail_url: `${url}/thumbnail`, width: null, height: null, favorite: true, favorited_at: favoritedAt };
}

function order(items: FavoriteItem[]): string[] {
  return [...items].sort(favoriteOrder).map(value => value.job_id);
}

let root: Root | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe("favorites order", () => {
  it("compares the api's microsecond times in full, so two marks within one millisecond keep the api's order", () => {
    // Within the same millisecond; by job id alone "b" would come first.
    const later = item("a", "2026-11-06T01:00:00.000200+00:00");
    const earlier = item("b", "2026-11-06T01:00:00.000100+00:00");
    expect(order([earlier, later])).toEqual(["a", "b"]);
    expect(withFavorite([earlier], later).map(value => value.job_id)).toEqual(["a", "b"]);
    expect(withFavorite([later], earlier).map(value => value.job_id)).toEqual(["a", "b"]);
  });

  it("reads the same instant in any offset or form, and breaks a true tie by job id and then image index, both descending", () => {
    expect(order([item("a", "2026-11-06T09:00:00.5+08:00"), item("b", "2026-11-06T01:00:00.400000Z")])).toEqual(["a", "b"]);
    expect(order([item("a", "2026-11-06T01:00:00Z"), item("b", "2026-11-06T01:00:00.000000+00:00")])).toEqual(["b", "a"]);
    const tied = [item("j", "2026-11-06T01:00:00+00:00", 0), item("j", "2026-11-06T01:00:00+00:00", 2)];
    expect([...tied].sort(favoriteOrder).map(value => value.image_index)).toEqual([2, 0]);
    // A time without a fraction is the start of its second, so it comes after one with a fraction.
    expect(order([item("a", "2026-11-06T01:00:00+00:00"), item("b", "2026-11-06T01:00:00.000001+00:00")])).toEqual(["b", "a"]);
  });
});

describe("favorite marks", () => {
  it("send one request for two changes of the same image asked in the same render", async () => {
    const requests: string[] = [];
    let release = () => {};
    const answer = new Promise<void>(resolve => { release = resolve; });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(`${init?.method} ${new URL(String(input), "http://api.test").pathname}`);
      await answer;
      return { ok: true, status: 200, json: async () => ({}) } as Response;
    }));
    let marks: ReturnType<typeof useFavoriteMarks> | undefined;
    function Probe() {
      marks = useFavoriteMarks();
      return null;
    }
    const container = document.createElement("div");
    root = createRoot(container);
    await act(async () => root!.render(<Probe />));
    let results: boolean[] = [];
    await act(async () => {
      const first = marks!.change("j", 0, true, false);
      const second = marks!.change("j", 0, false, true);
      release();
      results = await Promise.all([first, second]);
    });
    expect(requests).toEqual(["PUT /jobs/j/images/0/favorite"]);
    expect(results).toEqual([true, false]);
    expect(marks!.isFavorite("j", 0, false)).toBe(true);
    expect(marks!.isPending("j", 0)).toBe(false);
  });
});
