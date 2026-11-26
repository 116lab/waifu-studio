import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOCALE_STORAGE_KEY } from "../../i18n";
import { AppProviders } from "../../theme";
import { asciiDigits } from "./asciiDigits";
import { BatchCountField } from "./BatchCountField";
import type { DimensionValue } from "./imageSize";
import { ImageSizeControl } from "./ImageSizeControl";
import { SeedField } from "./SeedField";
import { VariationFields } from "./VariationFields";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

let root: Root | undefined;
let container: HTMLDivElement | undefined;

async function render(node: ReactNode): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => { root?.render(<AppProviders>{node}</AppProviders>); });
  return container;
}

/** Types `value` into the input as one input event, as an input method commits it, or while it is still composing. */
async function type(input: HTMLInputElement, value: string, isComposing = false): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing }));
  });
}

function Seed({ id }: { id?: string }) {
  const [value, setValue] = useState("");
  return <SeedField id={id} value={value} mode="fixed" onChange={setValue} onModeChange={() => {}} onRandomize={() => {}} />;
}

function Images() {
  const [value, setValue] = useState("1");
  return <BatchCountField value={value} onChange={setValue} />;
}

/** The Variation group's Strength, a number field, recording each value it reports. */
function Strength({ changes }: { changes: string[] }) {
  const [strength, setStrength] = useState("0.3");
  return (
    <VariationFields
      strength={strength}
      strengthBounds={{ min: 0, max: 1 }}
      onStrengthChange={(value) => { changes.push(value); setStrength(value); }}
      seed=""
      seedMode="fixed"
      onSeedChange={() => {}}
      onSeedModeChange={() => {}}
      onSeedRandomize={() => {}}
      active={false}
    />
  );
}

function Variation() {
  const [seed, setSeed] = useState("");
  return (
    <VariationFields
      strength="0.3"
      strengthBounds={{ min: 0, max: 1 }}
      onStrengthChange={() => {}}
      seed={seed}
      seedMode="fixed"
      onSeedChange={setSeed}
      onSeedModeChange={() => {}}
      onSeedRandomize={() => {}}
      active
    />
  );
}

beforeEach(() => {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh-Hant");
});

afterEach(async () => {
  if (root !== undefined) await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  window.localStorage.clear();
});

describe("full-width digits in the number fields", () => {
  it("turns only the full-width digits into ASCII digits", () => {
    expect(asciiDigits("０１２３４５６７８９")).toBe("0123456789");
    // The fields take no sign, so a full-width minus or plus stays as typed and the form still refuses it.
    expect(asciiDigits("1２a３－＋ ")).toBe("12a3－＋ ");
  });

  it("Seed holds the ASCII digits of full-width ones as they are typed", async () => {
    const target = await render(<Seed />);
    const input = target.querySelector<HTMLInputElement>("#seed")!;
    await type(input, "１２３");
    expect(input.value).toBe("123");
  });

  it("Images holds the ASCII digit of a full-width one as it is typed", async () => {
    const target = await render(<Images />);
    const input = target.querySelector<HTMLInputElement>("#batch-count")!;
    await type(input, "４");
    expect(input.value).toBe("4");
  });

  it("Variation seed holds the ASCII digits of full-width ones as they are typed", async () => {
    const target = await render(<Variation />);
    const input = target.querySelector<HTMLInputElement>("#variation-seed")!;
    await type(input, "９８７");
    expect(input.value).toBe("987");
  });

  it("Strength, a number field, holds the ASCII digits and point of full-width ones, typed or pasted, instead of dropping them", async () => {
    const changes: string[] = [];
    const target = await render(<Strength changes={changes} />);
    const input = target.querySelector<HTMLInputElement>("#variation-strength")!;
    for (const typed of ["０.５", "０．５", "０。５", "０｡５"]) {
      await type(input, "");
      await type(input, typed);
      expect(input.value, typed).toBe("0.5");
      expect(changes.at(-1), typed).toBe("0.5");
    }
  });

  it("Strength rebuilds a composition from what it held when it began, with the committed text in ASCII, and writes nothing while it composes", async () => {
    const changes: string[] = [];
    const target = await render(<Strength changes={changes} />);
    const input = target.querySelector<HTMLInputElement>("#variation-strength")!;
    await type(input, "");
    const setValue = (value: string) => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    await act(async () => { input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" })); });
    for (const composing of ["０", "０．", "０．５"]) {
      await act(async () => {
        setValue(composing);
        input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true, data: composing }));
      });
      // The formatter may drop what it cannot read, but nothing here turns the composing text into ASCII.
      expect(input.value, composing).not.toMatch(/[0-9]/);
      // As in Chromium, the formatter's rewrite ends the composition and the next step starts another one.
      await act(async () => { input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" })); });
    }
    // The commit lands on what the formatter left, as an input method's commit does.
    await act(async () => {
      setValue(`${input.value}０．５`);
      input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: false, data: "０．５", inputType: "insertText" }));
    });
    expect(input.value).toBe("0.5");
    expect(changes.at(-1)).toBe("0.5");
  });

  /** Starts a composition of `composing` after the Strength field's text, as Chromium does, and never commits it. */
  async function cutOffComposition(input: HTMLInputElement, composing: string): Promise<void> {
    await act(async () => { input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" })); });
    await act(async () => { input.dispatchEvent(new CompositionEvent("compositionupdate", { bubbles: true, data: composing })); });
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, `${input.value}${composing}`);
      input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true, data: composing }));
    });
  }

  it("Strength, left while an input method still composes, drops the composition: it keeps what it shows and the focus stays where it went", async () => {
    const changes: string[] = [];
    const target = await render(<><Strength changes={changes} /><button type="button" id="elsewhere">Elsewhere</button></>);
    const input = target.querySelector<HTMLInputElement>("#variation-strength")!;
    await type(input, "0.3");
    input.focus();
    await cutOffComposition(input, "５");
    // The formatter dropped the full-width digit; no commit comes.
    expect(input.value).toBe("0.3");
    const elsewhere = target.querySelector<HTMLButtonElement>("#elsewhere")!;
    await act(async () => { elsewhere.focus(); });
    // Past the browser's events for leaving the field and anything they put off.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(input.value).toBe("0.3");
    expect(changes.at(-1) ?? "0.3").toBe("0.3");
    expect(document.activeElement).toBe(elsewhere);
  });

  it("Strength never rebuilds an edit made after it was left with a composition pending", async () => {
    const changes: string[] = [];
    const target = await render(<><Strength changes={changes} /><button type="button" id="elsewhere">Elsewhere</button></>);
    const input = target.querySelector<HTMLInputElement>("#variation-strength")!;
    await type(input, "0.3");
    input.focus();
    await cutOffComposition(input, "５");
    await act(async () => { target.querySelector<HTMLButtonElement>("#elsewhere")!.focus(); });
    // Back in the field, 0.8 put over all of it with no key pressed first, as autofill or a text assistant does.
    input.focus();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "0.8");
      input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: false, data: "0.8", inputType: "insertReplacementText" }));
    });
    expect(input.value).toBe("0.8");
    expect(changes.at(-1)).toBe("0.8");
  });

  it("Strength never rebuilds a later edit from a composition no commit ended", async () => {
    const changes: string[] = [];
    const target = await render(<Strength changes={changes} />);
    const input = target.querySelector<HTMLInputElement>("#variation-strength")!;
    await type(input, "0.3");
    input.focus();
    await cutOffComposition(input, "");
    // A key that is not the input method's: the user selects all and types 0.8 over it.
    await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true })); });
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "0.8");
      input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: false, data: "0.8", inputType: "insertText" }));
    });
    expect(input.value).toBe("0.8");
    expect(changes.at(-1)).toBe("0.8");
  });

  it("Strength, after a composition that ends with only compositionend, rebuilds the field from its text", async () => {
    const changes: string[] = [];
    const target = await render(<Strength changes={changes} />);
    const input = target.querySelector<HTMLInputElement>("#variation-strength")!;
    await type(input, "");
    // The field has the focus, as one an input method composes in has.
    input.focus();
    await act(async () => { input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" })); });
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "０．５");
      input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true, data: "０．５" }));
    });
    await act(async () => { input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "０．５" })); });
    await vi.waitFor(() => expect(input.value).toBe("0.5"));
    expect(changes.at(-1)).toBe("0.5");
  });

  it("Width and Height hold the ASCII digits of full-width ones instead of dropping them", async () => {
    const sizes: { width: DimensionValue; height: DimensionValue }[] = [];
    function Size() {
      const [value, setValue] = useState<{ width: DimensionValue; height: DimensionValue }>({ width: 832, height: 1216 });
      return (
        <ImageSizeControl
          value={value}
          disabled={false}
          bounds={{ width: { default: 832, min: 64, max: 2048 }, height: { default: 1216, min: 64, max: 2048 } }}
          onChange={(next) => { sizes.push(next); setValue(next); }}
        />
      );
    }
    const target = await render(<Size />);
    const width = target.querySelector<HTMLInputElement>('[data-testid="size-width"]')!;
    const height = target.querySelector<HTMLInputElement>('[data-testid="size-height"]')!;
    await type(width, "１０２４");
    await type(height, "７６８");
    expect([width.value, height.value]).toEqual(["1024", "768"]);
    expect(sizes.at(-1)).toEqual({ width: 1024, height: 768 });
  });

  it("keeps the caret where it was when a full-width digit typed in the middle is turned into an ASCII one", async () => {
    const target = await render(<Seed />);
    const input = target.querySelector<HTMLInputElement>("#seed")!;
    await type(input, "13");
    for (const [typed, caret, expected] of [["1２3", 2, "123"], ["12９3", 3, "1293"]] as const) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, typed);
        input.setSelectionRange(caret, caret);
        input.dispatchEvent(new InputEvent("input", { bubbles: true }));
      });
      expect(input.value).toBe(expected);
      expect([input.selectionStart, input.selectionEnd]).toEqual([caret, caret]);
    }
  });

  it("leaves an input method's text alone while it composes and turns it into ASCII digits when it is committed", async () => {
    const target = await render(<Seed />);
    const input = target.querySelector<HTMLInputElement>("#seed")!;
    await type(input, "１２", true);
    expect(input.value).toBe("１２");
    await act(async () => { input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "１２" })); });
    expect(input.value).toBe("12");
  });
});
