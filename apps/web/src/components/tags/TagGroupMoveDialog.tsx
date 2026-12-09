import { useMemo, useState } from "react";
import { Autocomplete, Button, Group, Modal, Stack, Text } from "@mantine/core";
import type { TagGroup } from "../../api/client";
import { knownCategories } from "./TagGroupCategoriesModal";
import { useI18n } from "../../i18n";
import { categoryKey, categoryName, resolveShownCategory, type CategoryNamer } from "./tagGroupCategories";

// Stands in for the category name in a message, so the name can be shown in bold wherever the language puts it.
const STRONG = "\u0000";

function withStrong(message: string, strong: string) {
  const [before, after = ""] = message.split(STRONG);
  return <>{before}<strong>{strong}</strong>{after}</>;
}

export function TagGroupMoveDialog({
  opened,
  source,
  groups,
  isPickOne,
  busy,
  attempted,
  moved,
  total,
  failures,
  onClose,
  onMove,
  nameOf,
}: {
  opened: boolean;
  source: string | null;
  groups: TagGroup[];
  isPickOne: (category: string) => boolean;
  busy: boolean;
  attempted: boolean;
  moved: number;
  total: number;
  failures: TagGroup[];
  onClose: () => void;
  onMove: (source: string, target: string, items: TagGroup[]) => void;
  /** The names the selector gives categories, unique among those in use. */
  nameOf?: CategoryNamer;
}) {
  const { t } = useI18n();
  const shownCategory = nameOf ?? ((value: string) => categoryName(value, t));
  const [targetInput, setTargetInput] = useState("");
  const known = useMemo(() => knownCategories(groups), [groups]);
  const sourceGroups = source ? groups.filter((group) => categoryKey(group.category) === categoryKey(source)) : [];
  const resolution = resolveShownCategory(targetInput, known.flatMap((category) => [category.value, category.label]), shownCategory);
  const target = resolution.value;
  const validTarget = !!source && !!targetInput.trim() && resolution.valid && categoryKey(source) !== categoryKey(target);
  const merging = !!source && groups.some((group) => categoryKey(group.category) === categoryKey(target) && categoryKey(target) !== categoryKey(source));

  const resetAndClose = () => {
    if (busy) return;
    setTargetInput("");
    onClose();
  };

  return (
    <Modal opened={opened} onClose={resetAndClose} title={t("tagGroups.move.title")} size="sm" closeOnClickOutside={!busy} closeOnEscape={!busy} classNames={{ root: "ws-touch-targets" }}>
      <Stack gap="sm">
        <Text size="sm">{withStrong(t("tagGroups.move.from", { category: STRONG, count: sourceGroups.length }), source ? shownCategory(source) : "")}</Text>
        <Autocomplete
          label={t("tagGroups.move.target")}
          placeholder={t("tagGroups.move.targetPlaceholder")}
          data={Array.from(new Set(known.map((category) => shownCategory(category.value))))}
          value={targetInput}
          onChange={setTargetInput}
          error={targetInput && !resolution.valid ? t("tagGroups.error.categoryLength") : undefined}
          data-testid="input-move-category-target"
        />
        {targetInput.trim() && resolution.valid && (
          <Text size="xs" c="dimmed" data-testid="move-category-saved-as">{t("tagGroups.form.savedAs", { value: target })}</Text>
        )}
          {validTarget && !attempted && (
          <Text size="sm" data-testid="move-category-preview">
            {[
              t("tagGroups.move.preview", { count: sourceGroups.length, category: shownCategory(target) }),
              ...(merging ? [t("tagGroups.move.merge")] : []),
              t(isPickOne(target) ? "tagGroups.move.pickOneOn" : "tagGroups.move.pickOneOff"),
            ].join(t("common.sentenceSeparator"))}
          </Text>
        )}
        {source && targetInput.trim() && categoryKey(source) === categoryKey(target) && (
          <Text size="xs" c="red">{t("tagGroups.move.sameCategory")}</Text>
        )}
        {attempted && (
          <Stack gap="xs" data-testid="move-category-result">
            <Text size="sm">{t("tagGroups.move.result", { moved, total })}</Text>
            {failures.length > 0 && <>
              <Text size="sm">{t("tagGroups.move.failed", { names: failures.map((group) => group.name).join(t("common.listSeparator")) })}</Text>
              <Button size="xs" variant="light" disabled={busy || !validTarget} onClick={() => source && onMove(source, target, failures)} data-testid="btn-retry-failed-moves">
                {t("tagGroups.move.retry")}
              </Button>
            </>}
          </Stack>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={resetAndClose} disabled={busy}>{t("common.cancel")}</Button>
          {!attempted && <Button
              onClick={() => source && onMove(source, target, sourceGroups)}
              disabled={!validTarget || sourceGroups.length === 0 || busy}
              loading={busy}
              data-testid="btn-confirm-move-category"
            >
              {t("tagGroups.move.confirm", { count: sourceGroups.length })}
            </Button>}
        </Group>
      </Stack>
    </Modal>
  );
}
