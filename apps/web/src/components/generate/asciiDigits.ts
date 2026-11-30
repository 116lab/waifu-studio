import type { ChangeEvent, CompositionEvent, FocusEvent, KeyboardEvent, MouseEvent } from "react";

/** The text with each full-width digit, as a Chinese or Japanese input method types `１２３`, as its ASCII digit. */
export function asciiDigits(text: string): string {
  return text.replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xFEE0));
}

/**
 * The change and composition-end handlers of a text field that holds digits: what is typed reaches `onChange` with
 * full-width digits as ASCII ones, except while an input method is still composing, whose text is left alone until
 * it is committed.
 */
export function asciiDigitHandlers(onChange: (value: string) => void) {
  return {
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      const input = event.currentTarget;
      onChange((event.nativeEvent as InputEvent).isComposing ? input.value : asciiDigitsInPlace(input));
    },
    onCompositionEnd: (event: CompositionEvent<HTMLInputElement>) => onChange(asciiDigitsInPlace(event.currentTarget)),
  };
}

/**
 * The text with each full-width digit as its ASCII digit, and the full stops an input method types for a point, the
 * full-width `．`, the ideographic `。` of Chinese punctuation and Japanese input, and the halfwidth `｡`, as `.`,
 * for a number.
 */
export function asciiNumber(text: string): string {
  return asciiDigits(text).replace(/[．。｡]/g, ".");
}

/** What a number field held when an input method began to compose in it: its text and its selection. */
type CompositionStart = { value: string; start: number; end: number };
const compositions = new WeakMap<HTMLInputElement, CompositionStart>();

/**
 * For a Mantine NumberInput, whose number formatter drops every character that is not an ASCII digit or the decimal
 * point as it is typed, so `０.５` would become `.`. Committed text, typed or pasted, has its full-width digits and
 * full stops turned into ASCII ones in place, in the capture phase, before the formatter reads it.
 *
 * While an input method composes, this writes nothing to the field. The formatter rewrites the composing text as it
 * goes, keeping a `.` and dropping the full-width digits, which in Chromium ends the composition, so the next step
 * starts another one, and the input method then commits its whole text against what it believes the field holds,
 * so the field would end with neither. So the field is rebuilt when the text is committed: from what it held when
 * the first composition began, with the committed text, in ASCII, in place of the selection then, and the
 * formatter reads that: `１０２４` gives 1024 and `０．５` gives 0.5, at the start or in the middle, and an ASCII
 * composition gives what it did. The commit is the first input event that is not composing, whose text is the
 * committed one, taken before the formatter reads it; where a browser ends the composition with only a
 * `compositionend`, the field is rebuilt from its text once the browser's own events for it are through.
 *
 * A composition the field is left in, or that a key not the input method's follows, before any commit is dropped:
 * nothing is written and the field keeps what it shows. Once the formatter has cut a composition off, Chromium sends
 * nothing for its commit or its cancel, so the page cannot tell leaving it from cancelling it, and writing to a field
 * that has been left takes the focus back to it through the formatter.
 */
export const ASCII_NUMBER_INPUT = {
  onCompositionStartCapture: (event: CompositionEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    if (compositions.has(input)) return;
    const length = input.value.length;
    compositions.set(input, { value: input.value, start: input.selectionStart ?? length, end: input.selectionEnd ?? length });
  },
  // A key that is not the input method's drops a composition the field still waits on, so its start is never taken
  // for an edit made after it.
  onKeyDownCapture: (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.key === "Process") return;
    compositions.delete(event.currentTarget);
  },
  // Leaving the field drops it too; so a field the focus has left is never written to, as the field is left before
  // any later commit could be taken.
  onBlurCapture: (event: FocusEvent<HTMLInputElement>) => { compositions.delete(event.currentTarget); },
  // A click inside it may move the caret. While the field still holds just what it held as the composition began,
  // as after a cancelled one, which sends no event, the composition's place moves to where the click put the caret,
  // so a later commit lands there. Once the formatter has rewritten the field, as it does when it keeps the `.` of
  // `０.`, the composition keeps its start, which is what lets its commit replace the formatter's leftovers.
  onClickCapture: (event: MouseEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const began = compositions.get(input);
    if (began === undefined || input.value !== began.value) return;
    began.start = input.selectionStart ?? began.start;
    began.end = input.selectionEnd ?? began.end;
  },
  onChangeCapture: (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const native = event.nativeEvent as InputEvent;
    if (native.isComposing) return;
    const began = compositions.get(input);
    compositions.delete(input);
    if (began !== undefined && typeof native.data === "string") {
      rebuild(input, began, native.data);
      return;
    }
    replaceInPlace(input, asciiNumber);
  },
  onCompositionEndCapture: (event: CompositionEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const committed = event.data;
    setTimeout(() => {
      const began = compositions.get(input);
      // Taken already by the commit's input event, or dropped as the field was left.
      if (began === undefined) return;
      compositions.delete(input);
      if (!input.isConnected) return;
      rebuild(input, began, committed);
      // The text set with the prototype's setter, so React sees a change and the formatter reads it as one input.
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  },
};

/** Writes what the field held when a composition began, with `committed` in ASCII in place of its selection then. */
function rebuild(input: HTMLInputElement, began: CompositionStart, committed: string): void {
  const text = asciiNumber(committed);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
    input, began.value.slice(0, began.start) + text + began.value.slice(began.end),
  );
  const caret = began.start + text.length;
  input.setSelectionRange(caret, caret);
}

/**
 * The input's text with ASCII digits for full-width ones, written back into the input with its caret and selection
 * where they were, so an edit in the middle goes on there. Each digit is replaced by one character, so the
 * positions stay valid; without this the controlled value would move the caret to the end.
 */
function asciiDigitsInPlace(input: HTMLInputElement): string {
  return replaceInPlace(input, asciiDigits);
}

/** The input's text as `convert` gives it, which replaces each character by one, written back as above. */
function replaceInPlace(input: HTMLInputElement, convert: (text: string) => string): string {
  const value = convert(input.value);
  if (value !== input.value) {
    const { selectionStart, selectionEnd, selectionDirection } = input;
    input.value = value;
    if (selectionStart !== null && selectionEnd !== null) {
      input.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
    }
  }
  return value;
}
