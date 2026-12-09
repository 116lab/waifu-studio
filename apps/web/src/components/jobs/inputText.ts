/** A recorded job input as text: nothing recorded reads as empty. */
export function inputText(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}
