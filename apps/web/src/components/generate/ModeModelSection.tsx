import { ActionIcon, Alert, Anchor, Group, Popover, SegmentedControl, Select, Stack, Text } from "@mantine/core";
import { IconInfoCircle } from "@tabler/icons-react";
import type { Preset } from "../../api/client";
import { formatNotice, useI18n, type MessageKey, type Notice } from "../../i18n";
import type { RetouchMode } from "../retouch/useRetouchState";
import { inputText } from "../jobs/inputText";

type ModeModelSectionProps = {
  mode: RetouchMode;
  setMode: (mode: RetouchMode) => void;
  /** Why Retouch cannot be chosen, or null while it can. */
  modeSwitchNotice: MessageKey | null;
  presets: Preset[];
  presetsLoading: boolean;
  presetName: string | null;
  selectedPreset: Preset | undefined;
  /** True once the presets have loaded and none holds a model. */
  noModelDeployed: boolean;
  selectPreset: (name: string | null) => void;
  presetInfoOpen: boolean;
  setPresetInfoOpen: (open: boolean | ((open: boolean) => boolean)) => void;
  reusedLorasDiffer: boolean;
  reuseGroupNotice: { heading: Notice; lines: Notice[] } | null;
  setReuseGroupNotice: (notice: null) => void;
  reuseCastNotice: { heading: Notice; lines: Notice[]; note?: Notice } | null;
  setReuseCastNotice: (notice: null) => void;
};

/** The mode switch and the model: the preset choice with its info, and the notices a reuse leaves under it. */
export function ModeModelSection({
  mode, setMode, modeSwitchNotice, presets, presetsLoading, presetName, selectedPreset, noModelDeployed, selectPreset,
  presetInfoOpen, setPresetInfoOpen, reusedLorasDiffer, reuseGroupNotice, setReuseGroupNotice, reuseCastNotice,
  setReuseCastNotice,
}: ModeModelSectionProps) {
  const { t } = useI18n();
  return (
    <div className="generate-panel__mode-model">
      <div className="generate-panel__mode">
        <SegmentedControl
          value={mode}
          onChange={(value) => {
            if (value === "create" || selectedPreset?.inpaint != null) setMode(value as RetouchMode);
          }}
          data={[
            { value: "create", label: t("layout.create") },
            { value: "retouch", label: t("viewer.retouch"), disabled: presetsLoading || selectedPreset?.inpaint == null },
          ]}
          data-testid="mode-switch"
        />
        {modeSwitchNotice !== null && (
          <Text size="xs" c="dimmed" data-testid="mode-switch-reason">{t(modeSwitchNotice)}</Text>
        )}
      </div>

    <Stack component="section" gap="xs" aria-label={t("generate.model")} className="generate-panel__model" data-testid="output-model">
      {presetsLoading && (
        <Text role="status" c="dimmed">{t("generate.loadingPresets")}</Text>
      )}
      {noModelDeployed ? (
        <Stack role="status" gap={4} data-testid="no-model-notice">
          <Text fw={600}>{t("generate.noModel.title")}</Text>
          {/* The address is the one long word, so it may break anywhere rather than widen the panel. */}
          <Text size="sm" style={{ overflowWrap: "anywhere" }}>{t("generate.noModel.body")}</Text>
        </Stack>
      ) : (
        <Group align="flex-end" wrap="nowrap">
          <Select
            className="generate-panel__preset-select"
            id="preset"
            label={t("generate.preset.label")}
            placeholder={t("character.presetPlaceholder")}
            searchable
            // Placed against the viewport, the list cannot widen the page. Placed in the page, in the
            // phone's Create drawer it could be drawn past the right edge for a frame; the wider page
            // then moved the field, which hid the list, and the two kept undoing each other.
            comboboxProps={{ floatingStrategy: "fixed" }}
            value={presetName}
            title={selectedPreset?.name}
            disabled={presetsLoading}
            data={presets.map((preset) => ({ value: preset.name, label: preset.name }))}
            renderOption={({ option }) => (
              <Stack gap={0}>
                <Text size="sm">{option.label}</Text>
                <Text size="xs" c="dimmed">{presets.find((preset) => preset.name === option.value)?.model}</Text>
              </Stack>
            )}
            onChange={selectPreset}
            style={{ flex: 1 }}
          />
          {selectedPreset !== undefined && !presetsLoading && (
            <Popover position="bottom-end" withArrow withinPortal opened={presetInfoOpen} onChange={setPresetInfoOpen}>
              <Popover.Target>
                {/* The button keeps the focus while the popover is open, and Mantine closes a popover on Escape only
                    when the focus is inside it, so the button does, which leaves the panel's Escape for the next press. */}
                <ActionIcon type="button" size={36} variant="light" aria-label={t("generate.preset.info")} data-testid="preset-info-button"
                  onClick={() => setPresetInfoOpen((open) => !open)}
                  onKeyDown={(event) => { if (event.key === "Escape" && presetInfoOpen) setPresetInfoOpen(false); }}>
                  <IconInfoCircle size={18} aria-hidden="true" />
                </ActionIcon>
              </Popover.Target>
              {/* Licences and LoRA names can be long; the width limit lets the popover stay on a phone screen. */}
              <Popover.Dropdown data-testid="preset-info-popover" maw="min(28rem, calc(100vw - 2rem))">
                <Stack gap="xs">
                  <Text size="sm">
                    {t("generate.preset.licence", { licence: selectedPreset.license })}{" · "}
                    <Anchor size="sm" href={selectedPreset.source_url} target="_blank" rel="noopener noreferrer">
                      {t("generate.preset.modelCard")}
                    </Anchor>
                  </Text>
                  {selectedPreset.loras?.map((lora, index) => (
                    <Text key={`${lora.name}-${index}`} size="sm" style={{ overflowWrap: "anywhere" }}>
                      {t("generate.preset.lora", {
                        name: lora.name,
                        model: inputText(lora.strength_model),
                        clip: inputText(lora.strength_clip),
                      })}{" · "}
                      {t("generate.preset.loraLicence", { licence: lora.license })}{" · "}
                      <Anchor href={lora.source_url} target="_blank" rel="noopener noreferrer">{t("models.source")}</Anchor>
                    </Text>
                  ))}
                  {(selectedPreset.img2img === undefined || selectedPreset.img2img === null) && (
                    <Text size="sm">{t("generate.preset.noImageInput")}</Text>
                  )}
                </Stack>
              </Popover.Dropdown>
            </Popover>
          )}
        </Group>
      )}
      {reusedLorasDiffer && (
        <Text size="xs" c="dimmed">{t("generate.reused.lorasDiffer")}</Text>
      )}
      {reuseGroupNotice !== null && (
        <Alert
          color="yellow"
          withCloseButton
          onClose={() => setReuseGroupNotice(null)}
          data-testid="reuse-group-notice"
        >
          <Text size="sm" style={{ whiteSpace: "pre-line" }}>
            {[reuseGroupNotice.heading, ...reuseGroupNotice.lines].map((notice) => formatNotice(t, notice)).join("\n")}
          </Text>
        </Alert>
      )}
      {reuseCastNotice !== null && (
        <Alert
          color="yellow"
          withCloseButton
          onClose={() => setReuseCastNotice(null)}
          data-testid="reuse-cast-notice"
        >
          <Text size="sm">{formatNotice(t, reuseCastNotice.heading)}</Text>
          {reuseCastNotice.lines.length > 0 && (
            <Stack gap={2} mt="xs" data-testid="reuse-cast-notice-lines">
              {reuseCastNotice.lines.map((line, index) => {
                const text = formatNotice(t, line);
                return <Text size="sm" key={`${index}-${text}`}>{text}</Text>;
              })}
            </Stack>
          )}
          {reuseCastNotice.note !== undefined && (
            <Text size="sm" mt="xs" data-testid="reuse-cast-notice-note">{formatNotice(t, reuseCastNotice.note)}</Text>
          )}
        </Alert>
      )}
      </Stack>
    </div>
  );
}
