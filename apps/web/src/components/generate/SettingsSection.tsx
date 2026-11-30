import { Box, Button, Collapse, Group, SegmentedControl, Stack, Switch, Text } from "@mantine/core";
import { IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import type { RefObject } from "react";
import type { Preset } from "../../api/client";
import { useI18n } from "../../i18n";
import { randomSeed } from "../../seed";
import { DetailStepList, type DetailValue } from "../detail/DetailFields";
import { BatchCountField } from "./BatchCountField";
import { FieldHint } from "./FieldHint";
import { ImageSizeControl } from "./ImageSizeControl";
import type { ImageSizeValue } from "./reuseHelpers";
import { SeedField, type SeedMode } from "./SeedField";
import { SourceImageField, type SourceImageValue } from "./SourceImageField";
import { sourceThumbnailUrl } from "./sourceHelpers";
import { StepsField } from "./StepsField";
import { storeContentLevel } from "./contentLevel";
import { VariationFields, type StrengthBounds } from "./VariationFields";

type Rating = NonNullable<Preset["rating"]>;

type OutputSectionProps = {
  mode: "create" | "retouch";
  selectedPreset: Preset | undefined;
  imageSize: ImageSizeValue;
  setImageSize: (size: ImageSizeValue) => void;
  /** The chosen source image, which fixes the output size. */
  source: SourceImageValue | null;
  ratingMap: Rating;
  /** The tags of the chosen content level, or undefined while a reused job's level is shown. */
  ratingTags: Rating[string] | undefined;
  ratingLevel: string;
  setRatingLevel: (level: string) => void;
  ratingReused: boolean;
  setRatingReused: (reused: boolean) => void;
  reusedCaption: string;
};

/** The Output block: the image size and the content level, with the caption of what a reuse restored. */
export function OutputSection({
  mode, selectedPreset, imageSize, setImageSize, source, ratingMap, ratingTags, ratingLevel, setRatingLevel, ratingReused,
  setRatingReused, reusedCaption,
}: OutputSectionProps) {
  const { t } = useI18n();
  return (
    <Box
      component="section"
      aria-label={t("generate.output")}
      data-testid="output-block"
      className="generate-panel__output generate-panel__section"
    >
      <Text className="generate-panel__heading">{t("generate.output")}</Text>
      <Stack gap={12} className="generate-panel__output-stack">
        {mode === "create" && selectedPreset?.size != null && (
          <ImageSizeControl
            bounds={selectedPreset.size}
            value={imageSize}
            disabled={source !== null}
            onChange={setImageSize}
          />
        )}

        {selectedPreset !== undefined && (
          <Stack gap={6} aria-label={t("generate.content")} className="generate-panel__output-content">
            <Group gap={4} wrap="nowrap" className="generate-panel__label-row">
              <Text size="sm" fw={600} className="generate-panel__field-label">{t("generate.content")}</Text>
              {Object.keys(ratingMap).length > 0 && !ratingReused && (
                <FieldHint label={t("generate.content")} testId="rating-caption">
                  {t("generate.content.caption", {
                    positive: ratingTags?.style?.join(", ") || t("common.none"),
                    negative: ratingTags?.negative?.join(", ") || t("common.none"),
                  })}
                </FieldHint>
              )}
            </Group>
            {Object.keys(ratingMap).length === 0 ? (
              <Text size="xs" c="dimmed">{t("generate.content.none")}</Text>
            ) : (
              <>
                <SegmentedControl
                  fullWidth
                  aria-label={t("generate.content.level")}
                  data-testid="content-level-control"
                  value={ratingReused ? "reused" : ratingLevel}
                  onChange={(level) => { setRatingLevel(level); setRatingReused(false); storeContentLevel(level); }}
                  data={[
                    { value: "safe", label: t("generate.content.safe") },
                    { value: "sensitive", label: t("generate.content.sensitive") },
                    { value: "unrestricted", label: t("generate.content.unrestricted") },
                  ]}
                />
                {/* A reused job's level matches no option, so why none is chosen stays in sight. */}
                {ratingReused && (
                  <Text size="xs" c="dimmed" data-testid="rating-caption">{t("generate.content.reused")}</Text>
                )}
              </>
            )}
            {reusedCaption !== "" && (
              <Text size="xs" c="dimmed" data-testid="reused-settings-caption">
                {t("generate.reused.settings", { caption: reusedCaption })}
              </Text>
            )}
          </Stack>
        )}
      </Stack>
    </Box>
  );
}

type SettingsSectionProps = {
  mode: "create" | "retouch";
  selectedPreset: Preset | undefined;
  source: SourceImageValue | null;
  setSource: (source: SourceImageValue | null) => void;
  imageInputOpen: boolean;
  setImageInputOpen: (open: boolean | ((open: boolean) => boolean)) => void;
  denoise: number | null;
  setDenoise: (denoise: number) => void;
  detailOn: boolean;
  setDetailOn: (on: boolean) => void;
  detailSteps: DetailValue[] | null;
  setDetailSteps: (steps: DetailValue[]) => void;
  /** The id of the Detail hint, which its switch names as its description. */
  detailHintId: string;
  settingsOpen: boolean;
  /** Opens or closes Settings, and has the panel scroll its first field into view once it is open. */
  toggleSettings: () => void;
  /** Settings' fields, which scroll into view when its row has finished opening; the panel reads them. */
  settingsFieldsRef: RefObject<HTMLDivElement | null>;
  showSettingsFields: () => void;
  settingsSummary: string;
  seed: string;
  setSeed: (seed: string) => void;
  seedMode: SeedMode;
  setSeedMode: (mode: SeedMode) => void;
  batchCount: string;
  setBatchCount: (count: string) => void;
  steps: string;
  onStepsChange: (steps: string) => void;
  variationOffered: boolean;
  variationStrength: string;
  setVariationStrength: (strength: string) => void;
  strengthBounds: StrengthBounds;
  variationSeed: string;
  setVariationSeed: (seed: string) => void;
  variationSeedMode: SeedMode;
  setVariationSeedMode: (mode: SeedMode) => void;
  variationActive: boolean;
};

/** The Image input, Detail and Settings rows that close the form: each is folded away until opened, or offered by the preset. */
export function SettingsSection({
  mode, selectedPreset, source, setSource, imageInputOpen, setImageInputOpen, denoise, setDenoise, detailOn, setDetailOn,
  detailSteps, setDetailSteps, detailHintId, settingsOpen, toggleSettings, settingsFieldsRef, showSettingsFields,
  settingsSummary, seed, setSeed, seedMode, setSeedMode, batchCount, setBatchCount, steps, onStepsChange, variationOffered,
  variationStrength, setVariationStrength, strengthBounds, variationSeed, setVariationSeed, variationSeedMode,
  setVariationSeedMode, variationActive,
}: SettingsSectionProps) {
  const { t } = useI18n();
  const selectedDetail = selectedPreset?.detail ?? null;
  return (
    <>
      {mode === "create" && selectedPreset?.img2img != null && (
        <Stack gap={12}>
          <Button
            type="button"
            variant="subtle"
            className="generate-panel__toggle"
          leftSection={<span aria-hidden="true">{imageInputOpen ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}</span>}
            justify="space-between"
            aria-expanded={imageInputOpen}
            onClick={() => setImageInputOpen((opened) => !opened)}
            data-testid="toggle-image-input"
          >
            {t("generate.imageInput")}
          </Button>
          <Collapse expanded={imageInputOpen} keepMounted keepMountedMode="display-none">
            <SourceImageField
              img2img={selectedPreset.img2img}
              source={source}
              thumbnailUrl={source === null ? null : sourceThumbnailUrl(source)}
              onSourceChange={setSource}
              denoise={denoise ?? selectedPreset.img2img.denoise.default}
              onDenoiseChange={setDenoise}
            />
          </Collapse>
        </Stack>
      )}

      {mode === "create" && selectedDetail !== null && detailSteps !== null && (
        <Stack gap={6} className="generate-panel__detail" data-testid="detail-block">
          <Group gap={4} wrap="nowrap" align="flex-start">
            {/* Why the switch is off with an image input stays in sight; what Detail does is behind its (?). */}
            <Switch
              label={t("generate.detail")}
              description={source === null ? undefined : t("generate.detail.sourceHint")}
              aria-describedby={detailHintId}
              checked={detailOn}
              disabled={source !== null}
              onChange={(event) => setDetailOn(event.currentTarget.checked)}
            />
            <FieldHint label={t("generate.detail")} textId={detailHintId}>{t("generate.detail.description")}</FieldHint>
          </Group>
          {detailOn && source === null && (
            <DetailStepList detail={selectedDetail} steps={detailSteps} onChange={setDetailSteps} />
          )}
        </Stack>
      )}

      <Stack gap={8}>
        <Button
          type="button"
          variant="subtle"
          className="generate-panel__toggle"
          leftSection={<span aria-hidden="true">{settingsOpen ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}</span>}
          justify="space-between"
          aria-expanded={settingsOpen}
          onClick={toggleSettings}
          data-testid="toggle-settings"
        >
          <span>{t("viewer.settings")}</span>
          <Text size="xs" c="dimmed">
            {settingsSummary}
          </Text>
        </Button>
        <Collapse expanded={settingsOpen} keepMounted keepMountedMode="display-none" onTransitionEnd={showSettingsFields}>
          <div ref={settingsFieldsRef} className="generate-panel__settings" data-testid="settings-fields">
          <div className="generate-panel__settings-row">
            <SeedField
              value={seed}
              mode={seedMode}
              onChange={(value) => {
                setSeed(value);
                setSeedMode("fixed");
              }}
              onModeChange={setSeedMode}
              onRandomize={() => {
                setSeed(String(randomSeed()));
                setSeedMode("fixed");
              }}
            />
            <BatchCountField value={batchCount} onChange={setBatchCount} />
            <StepsField value={steps} onChange={onStepsChange} />
          </div>
          {variationOffered && (
            <div className="generate-panel__settings-row generate-panel__section">
              <VariationFields
                strength={variationStrength}
                strengthBounds={strengthBounds}
                onStrengthChange={setVariationStrength}
                seed={variationSeed}
                seedMode={variationSeedMode}
                active={variationActive}
                onSeedChange={(value) => {
                  setVariationSeed(value);
                  setVariationSeedMode("fixed");
                }}
                onSeedModeChange={setVariationSeedMode}
                onSeedRandomize={() => {
                  setVariationSeed(String(randomSeed()));
                  setVariationSeedMode("fixed");
                }}
              />
            </div>
          )}
          </div>
        </Collapse>
      </Stack>
    </>
  );
}
