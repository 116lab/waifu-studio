import { useState } from "react";
import {
  Button,
  Collapse,
  Group,
  NumberInput,
  SegmentedControl,
  Stack,
  Text,
} from "@mantine/core";
import { IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import { formatNotice, useI18n } from "../../i18n";
import { ASCII_NUMBER_INPUT } from "./asciiDigits";
import {
  aspectChips,
  imageSizeError,
  type DimensionValue,
  type ImageSizeBounds,
} from "./imageSize";

type ImageSizeControlProps = {
  bounds: ImageSizeBounds;
  value: { width: DimensionValue; height: DimensionValue };
  disabled: boolean;
  onChange: (value: { width: DimensionValue; height: DimensionValue }) => void;
};

function numeric(value: DimensionValue): number {
  return typeof value === "number" ? value : Number(value);
}

export function ImageSizeControl({
  bounds,
  value,
  disabled,
  onChange,
}: ImageSizeControlProps) {
  const { t } = useI18n();
  const [customOpen, setCustomOpen] = useState(false);
  const errors = imageSizeError(value, bounds);
  const width = numeric(value.width);
  const height = numeric(value.height);
  const valid = errors.width === null && errors.height === null;
  const orientation = width > height ? "landscape" : "portrait";
  const chips = aspectChips(bounds, orientation);
  const canReadArea = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
  // Dimensions and the area are strings, so they keep their digits as typed.
  const readout = canReadArea
    ? t("generate.size.readout", {
      width: String(value.width),
      height: String(value.height),
      megapixels: ((width * height) / 1_000_000).toFixed(1),
    })
    : t("generate.size.enter");
  const nativeArea = bounds.width.default * bounds.height.default;
  const chosenArea = width * height;
  const farFromNative = valid && (
    chosenArea > nativeArea * 1.6 || chosenArea < nativeArea * 0.5
  );
  const swapAllowed = valid && width !== height
    && imageSizeError({ width: height, height: width }, bounds).width === null
    && imageSizeError({ width: height, height: width }, bounds).height === null;

  return (
    <Stack gap={6} aria-label={t("generate.size.label")} data-testid="size-control">
      <Group gap="xs" justify="space-between" align="center" wrap="wrap" className="generate-panel__size-heading">
        <Text size="sm" fw={600}>{t("generate.size.label")}</Text>
        {width !== height && (
          <SegmentedControl
            aria-label={t("generate.size.orientation")}
            value={orientation}
            disabled={disabled || !swapAllowed}
            onChange={(next) => {
              if (next !== orientation && swapAllowed) {
                onChange({ width: height, height: width });
              }
            }}
            data={[
              { value: "portrait", label: t("generate.size.portrait") },
              { value: "landscape", label: t("generate.size.landscape") },
            ]}
          />
        )}
      </Group>
      {disabled && (
        <Text size="xs" c="dimmed" data-testid="size-source-note">
          {t("generate.size.followsSource")}
        </Text>
      )}
      <Group gap="xs" wrap="wrap" role="group" aria-label={t("generate.size.aspect")} className="generate-panel__size-chips">
        {chips.map((chip) => {
          const pressed = chip.size !== null
            && chip.size.width === width && chip.size.height === height;
          return (
            <Button
              key={chip.id}
              type="button"
              size="compact-sm"
              variant={pressed ? "filled" : "light"}
              aria-pressed={pressed}
              aria-label={chip.label}
              data-testid="size-chip"
              data-aspect={chip.label}
              disabled={disabled || chip.size === null}
              onClick={() => {
                if (chip.size !== null) onChange(chip.size);
              }}
            >
              {chip.label}
            </Button>
          );
        })}
      </Group>
      {farFromNative && (
        <Text size="xs" c="yellow" data-testid="size-warning">
          {t("generate.size.farFromNative", { width: String(bounds.width.default), height: String(bounds.height.default) })}
        </Text>
      )}
      <Text size="sm" data-testid="size-readout">{readout}</Text>
      <Button
        type="button"
        variant="subtle"
        className="generate-panel__toggle"
        leftSection={<span aria-hidden="true">{customOpen ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}</span>}
        justify="space-between"
        aria-expanded={customOpen}
        data-testid="toggle-custom-size"
        onClick={() => setCustomOpen((opened) => !opened)}
        disabled={disabled}
      >
        {t("generate.size.custom")}
      </Button>
      <Collapse expanded={customOpen} keepMounted keepMountedMode="display-none">
        <Group grow align="flex-start">
          <NumberInput
            label={t("generate.size.width")}
            value={value.width}
            min={bounds.width.min ?? undefined}
            max={bounds.width.max ?? undefined}
            step={8}
            error={errors.width === null ? null : formatNotice(t, errors.width)}
            data-testid="size-width"
            disabled={disabled}
            {...ASCII_NUMBER_INPUT}
            onChange={(next) => onChange({ ...value, width: next })}
          />
          <NumberInput
            label={t("generate.size.height")}
            value={value.height}
            min={bounds.height.min ?? undefined}
            max={bounds.height.max ?? undefined}
            step={8}
            error={errors.height === null ? null : formatNotice(t, errors.height)}
            data-testid="size-height"
            disabled={disabled}
            {...ASCII_NUMBER_INPUT}
            onChange={(next) => onChange({ ...value, height: next })}
          />
        </Group>
      </Collapse>
    </Stack>
  );
}
