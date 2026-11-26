import type { MessageKey } from "./messages/en";
import type { Translate } from "./translate";

/**
 * A message kept until it renders: a catalog key with params, where a param may itself be a
 * notice, or text that is shown as it is, such as an API error's own words. Formatting it when it
 * renders lets a language switch change a message that is already on screen.
 */
export type Notice =
  | { text: string }
  | { key: MessageKey; params?: Record<string, string | number | Notice> };

export function formatNotice(t: Translate, notice: Notice): string {
  if ("text" in notice) return notice.text;
  const params: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(notice.params ?? {})) {
    params[name] = typeof value === "object" ? formatNotice(t, value) : value;
  }
  return t(notice.key, params);
}

/** An Error that carries a notice, so a catcher can show it in the language current at render. */
export class NoticeError extends Error {
  readonly notice: Notice;

  constructor(notice: Notice) {
    super("text" in notice ? notice.text : notice.key);
    this.notice = notice;
  }
}
