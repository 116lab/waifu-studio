import { afterEach, describe, expect, it, vi } from "vitest";
import { randomSeed } from "./seed";

function stubWords(words: [number, number]) {
  const getRandomValues = vi.fn((array: Uint32Array) => {
    array.set(words);
    return array;
  });
  vi.stubGlobal("crypto", { getRandomValues });
  return getRandomValues;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("randomSeed", () => {
  it("maps all-zero words to zero", () => {
    stubWords([0, 0]);

    expect(randomSeed()).toBe(0);
  });

  it("masks all-ones words to the maximum safe integer", () => {
    stubWords([0xffff_ffff, 0xffff_ffff]);

    expect(randomSeed()).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("maps known words exactly and draws them from crypto.getRandomValues", () => {
    const getRandomValues = stubWords([0x0012_3456, 0x89ab_cdef]);

    expect(randomSeed()).toBe(0x12345689abcdef);
    expect(getRandomValues).toHaveBeenCalledTimes(1);
    expect(getRandomValues).toHaveBeenCalledWith(expect.any(Uint32Array));
  });
});
