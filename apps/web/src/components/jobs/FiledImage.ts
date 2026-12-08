import type { Job } from "../../api/client";

/** An image of a settled job the panel has added to an album its character card is bound to. */
export type FiledImage = { albumId: string; job: Job; index: number };
