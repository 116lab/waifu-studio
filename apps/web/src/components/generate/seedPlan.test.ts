import { describe, expect, it } from "vitest";
import { planSeeds } from "./seedPlan";

const counter = (...values: number[]) => {
  const queue = [...values];
  return () => queue.shift()!;
};
const INVALID = { key: "generate.seed.invalid", params: { max: String(Number.MAX_SAFE_INTEGER) } };

describe("planSeeds", () => {
  it("draws one seed for each image of a random batch and shows the first", () => {
    expect(planSeeds({ mode: "random", typed: "7", images: 3, keepFirst: false, draw: counter(11, 22, 33) }))
      .toEqual({ seed: 11, seeds: [11, 22, 33], shown: "11" });
  });

  it("draws one seed for the whole batch when every job keeps the first job's seed", () => {
    const draw = counter(5, 6, 7);
    expect(planSeeds({ mode: "random", typed: "", images: 3, keepFirst: true, draw }))
      .toEqual({ seed: 5, seeds: [5, 5, 5], shown: "5" });
    // Only one was drawn: the next draw is the second of the queue.
    expect(draw()).toBe(6);
  });

  it("counts a fixed seed up for each image and leaves the field alone", () => {
    expect(planSeeds({ mode: "fixed", typed: "100", images: 3, keepFirst: false, draw: counter() }))
      .toEqual({ seed: 100, seeds: [100, 101, 102], shown: null });
  });

  it("repeats a fixed seed when every job keeps the first job's seed", () => {
    expect(planSeeds({ mode: "fixed", typed: "100", images: 3, keepFirst: true, draw: counter() }))
      .toEqual({ seed: 100, seeds: [100, 100, 100], shown: null });
  });

  it.each(["", "abc", "-1", "1.5", " 12", "1e3", "9007199254740993"])("refuses the typed seed %j", (typed) => {
    expect(planSeeds({ mode: "fixed", typed, images: 1, keepFirst: false, draw: counter() })).toEqual({ error: INVALID });
  });

  it("refuses a fixed batch that would count past the largest safe integer, and says which seed and how many", () => {
    const max = String(Number.MAX_SAFE_INTEGER);
    expect(planSeeds({ mode: "fixed", typed: max, images: 2, keepFirst: false, draw: counter() }))
      .toEqual({ error: { key: "generate.images.seedOverflow", params: { seed: max, images: 2, max } } });
    expect(planSeeds({ mode: "fixed", typed: max, images: 1, keepFirst: false, draw: counter() })).toMatchObject({ seed: Number.MAX_SAFE_INTEGER });
  });

  it("does not draw for a fixed seed", () => {
    const draw = () => { throw new Error("drew"); };
    expect(planSeeds({ mode: "fixed", typed: "3", images: 2, keepFirst: false, draw })).toMatchObject({ seeds: [3, 4] });
  });
});
