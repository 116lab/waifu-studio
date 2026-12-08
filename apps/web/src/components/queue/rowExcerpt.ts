import type { Job } from "../../api/client";
import { inputText } from "../jobs/inputText";

/** A job's prompt as the popover's row shows it: up to 80 characters, then an ellipsis. */
export function rowExcerpt(job: Job): string {
  const prompt = inputText(job.inputs.prompt);
  return prompt.length > 80 ? `${prompt.slice(0, 80)}…` : prompt;
}
