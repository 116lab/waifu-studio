import { VisuallyHidden } from "@mantine/core";

/** A polite status is present before text arrives so screen readers announce the update. */
export function LiveStatus({ text, className }: { text: string; className?: string }) {
  return <VisuallyHidden role="status" aria-live="polite" aria-atomic="true" className={className}>{text}</VisuallyHidden>;
}
