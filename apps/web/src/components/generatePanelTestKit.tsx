import type { ComponentProps, ComponentType } from "react";
import { InlineQueue } from "./queue/InlineQueue";
import { QueueProvider } from "./queue/QueueProvider";

/** The queue's props, which App gives the provider and not the form. */
type QueueProps = Pick<ComponentProps<typeof QueueProvider>, "onJobSettled" | "onJobDeleted" | "onImageFiled" | "deletedJobIds" | "receivedJob" | "onReceivedJobConsumed">;

/**
 * The form under a queue provider with the inline queue beside it, as the standalone form was: the queue's
 * props go to the provider and the rest to the form. The form is passed in, since only App and tests import it.
 */
export function withQueue<Props extends object>(Panel: ComponentType<Props>) {
  return function PanelWithQueue({ onJobSettled, onJobDeleted, onImageFiled, deletedJobIds, receivedJob, onReceivedJobConsumed, ...panel }: Props & QueueProps) {
    return (
      <QueueProvider onJobSettled={onJobSettled} onJobDeleted={onJobDeleted} onImageFiled={onImageFiled} deletedJobIds={deletedJobIds}
        receivedJob={receivedJob} onReceivedJobConsumed={onReceivedJobConsumed}>
        <Panel {...(panel as unknown as Props)} />
        <InlineQueue />
      </QueueProvider>
    );
  };
}
