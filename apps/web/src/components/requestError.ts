import { ApiError, type ApiErrorCode, type ApiErrorParams } from "../api/client";
import { hasMessage, NoticeError, type MessageKey, type Notice } from "../i18n";

/**
 * How each API error code is shown. `message`: the catalog message `apiError.<code>` filled from
 * the error's params, without the API's text. `message+text`: that message with the API's text in
 * its `{error}` placeholder, one message per text, for codes whose text carries what a fixed
 * message would lose. `text`: the API's text as returned. `fallback`: the API's text is never
 * shown, so the screen's fallback is. A code the client does not know is shown as returned.
 */
type Shown = "message" | "message+text" | "text" | "fallback";

export const API_ERROR_SHOWN = {
  validation_error: "message+text",
  not_found: "message",
  method_not_allowed: "message",
  http_error: "message+text",
  internal_error: "fallback",
  job_service_not_ready: "message",
  presets_not_ready: "message",
  forbidden: "message",
  admin_token_not_configured: "message",
  job_not_found: "message",
  job_active: "message",
  job_not_trashed: "message",
  job_not_queued: "message",
  job_cursor_not_found: "message",
  backend_unavailable: "message",
  unknown_preset: "message",
  preset_workflow_mismatch: "message",
  detail_unavailable: "message",
  mask_detail_unavailable: "message",
  detector_unavailable: "message+text",
  no_model_deployed: "message",
  unknown_workflow: "message",
  invalid_inputs: "message+text",
  idempotency_conflict: "message",
  image_not_found: "message",
  invalid_thumbnail_size: "message",
  source_image_not_found: "message",
  source_image_invalid: "message+text",
  source_image_too_large: "message",
  source_image_unsupported_type: "message",
  mask_image_not_found: "message",
  mask_invalid: "message+text",
  mask_too_large: "message",
  mask_unsupported_type: "message",
  album_not_found: "message",
  album_item_not_found: "message",
  album_cover_not_member: "message",
  album_name_conflict: "message",
  invalid_album_name: "message",
  character_not_found: "message",
  character_name_conflict: "message",
  invalid_character_name: "message",
  tag_group_not_found: "message",
  tag_group_name_conflict: "message",
  invalid_tag_group_name: "message",
  invalid_tag_group_tags: "message+text",
  unknown_model: "message",
  model_busy: "message",
  model_already_present: "message",
  model_not_present: "message",
  models_lock_stale: "message",
  helper_unreachable: "message",
  helper_rejected: "message",
  request_body_not_allowed: "message",
  tagger_unavailable: "message+text",
  tagger_folder_unavailable: "message",
  tagger_busy: "message",
} as const satisfies Record<ApiErrorCode, Shown>;

type MessageCode = {
  [C in ApiErrorCode]: (typeof API_ERROR_SHOWN)[C] extends "message" | "message+text" ? C : never;
}[ApiErrorCode];
// Typecheck fails when a code shown by a message has no catalog message.
const messageKeysExist: `apiError.${MessageCode}` extends MessageKey ? true : never = true;
void messageKeysExist;

export function isApiErrorCode(code: string | undefined): code is ApiErrorCode {
  return code !== undefined && Object.hasOwn(API_ERROR_SHOWN, code);
}

function messageNotice(code: ApiErrorCode, params: ApiErrorParams | undefined, text: string): Notice {
  const filled: Record<string, string | number | Notice> = { ...params, error: { text } };
  // A tag group kind is a built-in value, so it is translated; one the catalogs do not know is shown as sent.
  const kind = params?.kind;
  const kindKey = `generate.reuse.kind.${String(kind)}`;
  if (typeof kind === "string") filled.kind = hasMessage(kindKey) ? { key: kindKey } : { text: kind };
  // A code that reaches here is shown by a message, which messageKeysExist holds to be in the catalog.
  return { key: `apiError.${code}` as MessageKey, params: filled };
}

/**
 * The fixed message for a code shown by a message alone, or undefined for a code whose message
 * needs the API's text, a code shown as returned and an unknown code.
 */
export function apiErrorMessage(code: string | undefined, params?: ApiErrorParams): Notice | undefined {
  return isApiErrorCode(code) && API_ERROR_SHOWN[code] === "message" ? messageNotice(code, params, "") : undefined;
}

/**
 * What to show for an API error, one notice per line, chosen by its code as `API_ERROR_SHOWN`
 * says: one fixed message, one message per text, or each text as returned. Empty when there is
 * nothing to show: no text and no fixed message, or a code whose text is never shown.
 */
export function apiErrorNotices(error: ApiError): Notice[] {
  const kept = error.errors.filter((text) => text.trim() !== "");
  const code = error.code;
  const shown: Shown = isApiErrorCode(code) ? API_ERROR_SHOWN[code] : "text";
  if (!isApiErrorCode(code) || shown === "text") return kept.map((text) => ({ text }));
  if (shown === "fallback") return [];
  if (shown === "message") return [messageNotice(code, error.params, kept.join(" "))];
  return kept.map((text) => messageNotice(code, error.params, text));
}

/**
 * An API error as one notice: its lines as apiErrorNotices gives them, texts shown as returned
 * joined by a space as before and messages joined with the locale's separator, or undefined when
 * there is nothing to show.
 */
export function apiErrorNotice(error: ApiError): Notice | undefined {
  const notices = apiErrorNotices(error);
  if (notices.length === 0) return undefined;
  const texts = notices.flatMap((notice) => ("text" in notice ? [notice.text] : []));
  if (texts.length === notices.length) return { text: texts.join(" ") };
  return notices.reduce((first, second) => ({ key: "apiError.joined", params: { first, second } }));
}

/**
 * What to show for a failed request: the notice a NoticeError carries, or the API error chosen by
 * its code as apiErrorNotice gives it, or `fallback` when the error has nothing to show. An
 * ApiError without errors has no text: its message is built by the client, not returned by the
 * API, so it is never shown.
 */
export function requestError(error: unknown, fallback: MessageKey = "common.requestFailed"): Notice {
  if (error instanceof NoticeError) return error.notice;
  if (error instanceof ApiError) return apiErrorNotice(error) ?? { key: fallback };
  const text = error instanceof Error ? error.message : "";
  return text.trim() === "" ? { key: fallback } : { text };
}

/**
 * What to show for a failed request: an API error's message chosen by its code or each of its own
 * error texts as returned, as apiErrorNotices decides, the notice a NoticeError carries, or a
 * translated message when the API could not be reached or an error has nothing to show.
 */
export function errorMessages(error: unknown): Notice[] {
  const notices = error instanceof ApiError ? apiErrorNotices(error) : [];
  if (notices.length > 0) return notices;
  // fetch rejects with a TypeError when the request never reaches the API.
  if (error instanceof TypeError || !(error instanceof Error)) return [{ key: "generate.unreachable" }];
  return [requestError(error)];
}
