import type { Notice } from "../../i18n";
import type { SeedMode } from "./SeedField";
import { consecutiveSeeds } from "./submitHelpers";

const INVALID_SEED_NOTICE: Notice = { key: "generate.seed.invalid", params: { max: String(Number.MAX_SAFE_INTEGER) } };

type SeedPlanInput = {
  mode: SeedMode;
  /** The Seed field as typed; with a random seed it is replaced by the seed drawn. */
  typed: string;
  /** The jobs of the batch. */
  images: number;
  /** Every job keeps the first job's seed, as with a variation, which varies another input instead; so one seed is drawn. */
  keepFirst: boolean;
  draw: () => number;
};

export type SeedPlan =
  | {
      /** The first job's seed. */
      seed: number;
      /** The seed of each job, in order. */
      seeds: number[];
      /** The seed to show in the Seed field, which a random seed puts there before anything is posted, or null to leave it. */
      shown: string | null;
    }
  | { error: Notice };

/**
 * The seed of each job of a batch: drawn for a random seed, one each (or one for all, with `keepFirst`), and for a fixed
 * seed the field's own value counting up, or repeated with `keepFirst`. A typed seed that is not a safe non-negative
 * integer, or a batch that would count past the largest, is refused with the notice that says so.
 */
export function planSeeds({ mode, typed, images, keepFirst, draw }: SeedPlanInput): SeedPlan {
  const drawn = mode === "random" ? Array.from({ length: keepFirst ? 1 : images }, () => draw()) : [];
  const rawSeed = mode === "random" ? String(drawn[0]) : typed;
  if (!/^[0-9]+$/.test(rawSeed)) return { error: INVALID_SEED_NOTICE };
  const seed = Number(rawSeed);
  if (!Number.isSafeInteger(seed) || seed < 0) return { error: INVALID_SEED_NOTICE };
  const seeds = keepFirst ? Array.from({ length: images }, () => seed)
    : mode === "random" ? drawn : consecutiveSeeds(seed, images);
  if (seeds === null) {
    return { error: { key: "generate.images.seedOverflow", params: { seed: rawSeed, images, max: String(Number.MAX_SAFE_INTEGER) } } };
  }
  return { seed, seeds, shown: mode === "random" ? rawSeed : null };
}
