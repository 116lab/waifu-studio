import { Text } from "@mantine/core";
import type { ReactNode } from "react";
import type { Job } from "../../api/client";
import type { Translate } from "../../i18n";
import { detailStepRecords, maskDetailRecord } from "./jobRecipe";

export function parameterValue(job: Job, key: string, t: Translate): string {
  const value = job.inputs[key];
  return typeof value === "string" || typeof value === "number" ? String(value) : t("viewer.notProvided");
}

const RATINGS: readonly string[] = ["safe", "sensitive", "unrestricted"] satisfies NonNullable<NonNullable<Job["settings"]>["rating"]>[];

/** The translated content level; a level the client does not know is shown as recorded. */
export function ratingLabel(rating: string | null | undefined, t: Translate): string {
  if (rating === null || rating === undefined) return t("common.none");
  return RATINGS.includes(rating) ? t(`rating.${rating as "safe" | "sensitive" | "unrestricted"}`) : rating;
}

/**
 * The detail a job ran: a detail job's kind, and each detail step, of a detail job or a detailed generation,
 * as one line of its detector, denoise and threshold, numbered when there are several. A detail job recorded
 * before detail had steps shows its detector and threshold, its denoise being shown with its source. A mask
 * detail shows its context and edge blend, as the form names them, its denoise too being shown with its source.
 */
export function detailLines(job: Job, t: Translate): ReactNode {
  const row = (label: string, value: string) => <Text key={label} style={{ overflowWrap: "anywhere" }}><Text span fw={600}>{label}</Text> {value}</Text>;
  const maskDetail = maskDetailRecord(job);
  if (maskDetail !== null) {
    const value = (key: string) => typeof maskDetail[key] === "number" ? String(maskDetail[key]) : t("viewer.notProvided");
    return row(t("viewer.label.maskDetail"), typeof maskDetail["feather"] === "number"
      ? t("viewer.maskDetail.summaryFeather", { context: value("crop_factor"), feather: value("feather") })
      : t("viewer.maskDetail.summary", { context: value("crop_factor") }));
  }
  const steps = detailStepRecords(job.inputs["detail"]);
  const kind = job.settings?.mode === "detail" ? row(t("viewer.label.kind"), t("gallery.filters.kind.detail")) : null;
  if (steps === null) {
    return kind === null ? null : <>
      {kind}
      {row(t("viewer.label.detector"), parameterValue(job, "detector", t))}
      {row(t("viewer.label.threshold"), parameterValue(job, "threshold", t))}
    </>;
  }
  return <>
    {kind}
    {steps.map((step, position) => {
      const value = (key: string) => typeof step[key] === "string" || typeof step[key] === "number" ? String(step[key]) : t("viewer.notProvided");
      return row(steps.length === 1 ? t("viewer.label.detail") : t("viewer.label.detailStep", { step: position + 1 }), t("viewer.detail.summary", {
        detector: value("detector"), denoise: value("denoise"), threshold: value("threshold"),
      }));
    })}
  </>;
}

// A copy row keeps its button at full size: the text takes the remaining width and wraps.
export const copyRowText = { flex: 1, minWidth: 0 } as const;
export const copyRowButton = { flexShrink: 0 } as const;
