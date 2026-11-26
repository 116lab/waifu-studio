function inputText(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

/** A recorded LoRA with its strengths as recorded, as text so they keep their digits. */
export type LoraEntry = { name: string; model: string; clip: string };

export function loraEntries(value: unknown): LoraEntry[] | null {
  if (!Array.isArray(value)) return null;
  const entries = value.flatMap((entry): LoraEntry[] => {
    if (typeof entry !== "object" || entry === null) return [];
    const lora = entry as Record<string, unknown>;
    if (typeof lora["name"] !== "string") return [];
    return [{ name: lora["name"], model: inputText(lora["strength_model"]), clip: inputText(lora["strength_clip"]) }];
  });
  return entries.length === 0 ? null : entries;
}
