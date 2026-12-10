import { getDefaultZIndex } from "@mantine/core";
import { useI18n } from "../../i18n";
import { ConfirmDialog } from "../ui/ConfirmDialog";

type QueueCancelDialogsProps = {
  cancelId: string | null;
  setCancelId: (id: string | null) => void;
  cancelling: boolean;
  cancelGeneration: () => Promise<void>;
  batchCancelIds: readonly string[] | null;
  batchRunning: boolean;
  closeBatchCancel: () => void;
  cancelBatch: () => Promise<void>;
};

/** The confirmations the queue asks for to cancel jobs: one job, and the ticked jobs. */
export function QueueCancelDialogs({
  cancelId, setCancelId, cancelling, cancelGeneration, batchCancelIds, batchRunning, closeBatchCancel, cancelBatch,
}: QueueCancelDialogsProps) {
  const { t } = useI18n();
  return (
    <>
      <ConfirmDialog opened={cancelId !== null} onClose={() => setCancelId(null)} busy={cancelling}
        title={t("queue.confirm.title")} cancelLabel={t("queue.confirm.keep")}
        confirmLabel={t("queue.confirm.delete")} confirmColor="red" onConfirm={cancelGeneration} />

      {/* Above the top bar's queue popover, which stays open beneath it to show the batch's result. */}
      <ConfirmDialog opened={batchCancelIds !== null} onClose={closeBatchCancel} busy={batchRunning} returnFocus={false}
        zIndex={getDefaultZIndex("popover") + 1}
        title={t("queue.batch.confirm.title", { count: batchCancelIds?.length ?? 0 })} cancelLabel={t("queue.batch.confirm.keep")}
        confirmLabel={t("queue.confirm.delete")} confirmColor="red" onConfirm={cancelBatch} />
    </>
  );
}
