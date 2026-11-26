import { describe, expect, it } from "vitest";
import { ApiError, type ApiErrorParams } from "../api/client";
import schema from "../api/schema.d.ts?raw";
import { formatNotice, NoticeError } from "../i18n";
import { en } from "../i18n/messages/en";
import { zhHant } from "../i18n/messages/zh-Hant";
import { createTranslator } from "../i18n/translate";
import { API_ERROR_SHOWN, apiErrorNotices, requestError } from "./requestError";

const ZH_LIMITS = {
  invalid_thumbnail_size: "縮圖尺寸必須是 256、512 或 1024。",
  source_image_too_large: "來源圖片不可超過 8 MiB。",
  mask_too_large: "遮罩不可超過 8 MiB。",
  mask_unsupported_type: "遮罩必須是有效的 PNG 圖片。",
  invalid_album_name: "相簿名稱去除前後空白後須為 1–64 個字元。",
  invalid_character_name: "角色卡名稱須為 1 到 64 個字元。",
  invalid_tag_group_name: "標籤組名稱須為 1 到 64 個字元。",
};

const schemaCodes = (): string[] => {
  const union = /^\s*ErrorCode: (.+);$/m.exec(schema)?.[1] ?? "";
  return Array.from(union.matchAll(/"([^"]+)"/g), (match) => match[1]!);
};

const placeholders = (message: string): string[] => Array.from(message.matchAll(/\{(\w+)\}/g), (match) => match[1]!).sort();

const shown = (locale: "en" | "zh-Hant", error: unknown, fallback?: Parameters<typeof requestError>[1]) =>
  formatNotice(createTranslator(locale), requestError(error, fallback));

describe("API error codes", () => {
  it("every code in the web schema has a message in each catalog or is listed as shown as returned or by the fallback", () => {
    const codes = schemaCodes();
    expect(codes.length).toBeGreaterThan(40);
    expect(Object.keys(API_ERROR_SHOWN).sort()).toEqual([...codes].sort());
    for (const code of codes) {
      const shownAs: string = API_ERROR_SHOWN[code as keyof typeof API_ERROR_SHOWN];
      const key = `apiError.${code}`;
      if (shownAs === "text" || shownAs === "fallback") {
        expect(Object.hasOwn(en, key), key).toBe(false);
        continue;
      }
      const english = (en as Record<string, unknown>)[key];
      const chinese = (zhHant as Record<string, unknown>)[key];
      expect(typeof english, key).toBe("string");
      expect(typeof chinese, key).toBe("string");
      // A message shown with the API's text holds it in {error}; a fixed message never does.
      expect(placeholders(english as string).includes("error"), key).toBe(shownAs === "message+text");
      expect(placeholders(chinese as string).includes("error"), key).toBe(shownAs === "message+text");
      expect(placeholders(chinese as string), key).toEqual(placeholders(english as string));
    }
  });

  it("a message is chosen by the code, fills in names as data and is translated", () => {
    const conflict = new ApiError(409, ["album name already exists"], "album_name_conflict");
    expect(shown("zh-Hant", conflict)).toBe("已有同名的相簿。");
    const preset = new ApiError(422, ["unknown or disabled preset: 夏日 anime"], "unknown_preset", { preset: "夏日 anime" });
    expect(shown("zh-Hant", preset)).toBe("預設集不存在或已停用：夏日 anime");
    const kind = (value: string) => new ApiError(409, [`a ${value} tag group with this name already exists`], "tag_group_name_conflict", { kind: value });
    expect(shown("zh-Hant", kind("negative"))).toBe("已有同名的「負面」標籤組");
    expect(shown("zh-Hant", kind("pose"))).toBe("已有同名的「pose」標籤組");
  });

  it("Traditional Chinese messages say what happened in the catalog's terms and keep names as given", () => {
    const zh: [code: string, params: ApiErrorParams | undefined, message: string][] = [
      ["unknown_workflow", { workflow: "img2img-v2" }, "找不到工作流：img2img-v2"],
      ["idempotency_conflict", { key: "k-1" }, "請求識別碼 k-1 已用於內容不同的請求。"],
      ["album_item_not_found", undefined, "這張圖片不在這個相簿中。"],
      ["source_image_unsupported_type", undefined, "來源圖片必須是 PNG、JPEG 或 WebP。"],
      ["job_cursor_not_found", undefined, "找不到用來接續載入的工作。"],
    ];
    for (const [code, params, message] of zh) {
      expect(shown("zh-Hant", new ApiError(400, ["the api's words"], code, params)), code).toBe(message);
    }
  });

  it("a code whose api detail is one fixed sentence is shown by a fixed message with that sentence's numbers", () => {
    for (const [code, message] of Object.entries(ZH_LIMITS)) {
      expect(API_ERROR_SHOWN[code as keyof typeof ZH_LIMITS], code).toBe("message");
      expect(shown("zh-Hant", new ApiError(422, ["the api's words"], code)), code).toBe(message);
    }
    // mask_unsupported_type has two details, a file that is not a PNG and a PNG that cannot be
    // read; “a valid PNG” covers both.
    expect(shown("zh-Hant", new ApiError(415, ["mask must be a PNG image"], "mask_unsupported_type"))).toBe("遮罩必須是有效的 PNG 圖片。");
  });

  it("a code whose text says more than a message is shown after the message, an unknown or uncoded error as returned, and no text by the fallback", () => {
    expect(shown("zh-Hant", new ApiError(422, ["tag group cannot contain more than 128 tags"], "invalid_tag_group_tags")))
      .toBe("標籤無效：tag group cannot contain more than 128 tags");
    expect(shown("zh-Hant", new ApiError(400, ["Bad Request"], "http_error"))).toBe("操作失敗：Bad Request");
    expect(shown("en", new ApiError(400, ["Bad Request"], "http_error"))).toBe("Bad Request");
    expect(shown("zh-Hant", new ApiError(409, ["albums are read-only"], "albums_read_only"))).toBe("albums are read-only");
    expect(shown("zh-Hant", new ApiError(502, ["Bad Gateway"]))).toBe("Bad Gateway");
    // The client drops an internal_error's text, and the table never shows one: the fallback shows.
    expect(shown("zh-Hant", new ApiError(500, [], "internal_error"), "albums.requestFailed")).toBe("相簿操作失敗。");
    expect(shown("en", new ApiError(500, ["Internal Server Error"], "internal_error"), "albums.requestFailed")).toBe("Album request failed.");
    expect(shown("zh-Hant", new ApiError(422, [], "invalid_inputs"))).toBe("操作失敗。");
    expect(shown("zh-Hant", new NoticeError({ key: "albums.requestFailed" }))).toBe("相簿操作失敗。");
  });

  it("each text of a code shown with its text keeps its own message, and a fixed message is shown once", () => {
    const lines = (error: ApiError) => apiErrorNotices(error).map((notice) => formatNotice(createTranslator("zh-Hant"), notice));
    const twoInputs = new ApiError(422, ["steps must be at most 150", "seed must be integer"], "invalid_inputs");
    expect(lines(twoInputs)).toEqual(["無法建立工作：steps must be at most 150", "無法建立工作：seed must be integer"]);
    // A screen that shows one notice joins the messages; English reads the API's texts as before.
    expect(shown("zh-Hant", twoInputs)).toBe("無法建立工作：steps must be at most 150；無法建立工作：seed must be integer");
    expect(shown("en", twoInputs)).toBe("steps must be at most 150 seed must be integer");
    expect(shown("zh-Hant", new ApiError(422, ["a", "b"]))).toBe("a b");
    expect(lines(new ApiError(422, ["no model is deployed"], "no_model_deployed"))).toEqual(["目前沒有部署任何模型。"]);
    expect(lines(new ApiError(422, ["a", "b"]))).toEqual(["a", "b"]);
  });
});

// The API's text and params for each code, as its raise sites send them.
type Answer = [code: string, errors: string[], params?: ApiErrorParams];

// English keeps these words exactly as the API wrote them.
const KEPT: Answer[] = [
  ["validation_error", ["Field required"]],
  ["not_found", ["Not Found"]],
  ["method_not_allowed", ["Method Not Allowed"]],
  ["http_error", ["Bad Request"]],
  ["job_service_not_ready", ["job service is not ready"]],
  ["presets_not_ready", ["presets are not ready"]],
  ["job_not_found", ["job not found"]],
  ["job_cursor_not_found", ["job cursor not found"]],
  ["backend_unavailable", ["backend unavailable; the job was kept"]],
  ["unknown_preset", ["unknown or disabled preset: anime"], { preset: "anime" }],
  ["preset_workflow_mismatch", ["preset 'anime' uses workflow 'txt2img', not 'img2img'"], { preset: "anime", preset_workflow: "txt2img", workflow: "img2img" }],
  ["detail_unavailable", ["detail needs a preset with a detail workflow"], { preset: "anime" }],
  ["mask_detail_unavailable", ["mask detail needs a preset with a mask detail workflow"], { preset: "anime" }],
  ["detector_unavailable", ["detail step 1: detector 'bbox/boxes.pt' has no file at ultralytics/bbox/boxes.pt"], { detector: "bbox/boxes.pt" }],
  ["no_model_deployed", ["no model is deployed"]],
  ["unknown_workflow", ["unknown workflow: img2img"], { workflow: "img2img" }],
  ["invalid_inputs", ["mask is required for this workflow"]],
  ["idempotency_conflict", ["idempotency key 'k-1' was used with a different request"], { key: "k-1" }],
  ["image_not_found", ["image not found"]],
  ["invalid_thumbnail_size", ["size must be 256, 512 or 1024"]],
  ["source_image_not_found", ["source image not found"]],
  ["source_image_invalid", ["source image side must be at most 8192 pixels"]],
  ["source_image_too_large", ["source image must be at most 8 MiB"]],
  ["source_image_unsupported_type", ["unsupported source image signature"]],
  ["mask_image_not_found", ["mask image not found"]],
  ["mask_invalid", ["mask is empty"]],
  ["mask_too_large", ["mask must be at most 8 MiB"]],
  ["mask_unsupported_type", ["mask must be a valid PNG image"]],
  ["album_not_found", ["album not found"]],
  ["album_item_not_found", ["album item not found"]],
  ["album_cover_not_member", ["album cover is not an item of this album"]],
  ["album_name_conflict", ["album name already exists"]],
  ["invalid_album_name", ["album name must contain 1–64 characters"]],
  ["character_not_found", ["character card not found"]],
  ["character_name_conflict", ["character card with this name already exists"]],
  ["invalid_character_name", ["character name must contain 1–64 characters"]],
  ["tag_group_not_found", ["tag group not found"]],
  ["tag_group_name_conflict", ["a style tag group with this name already exists"], { kind: "style" }],
  ["invalid_tag_group_name", ["tag group name must contain 1–64 characters"]],
  ["invalid_tag_group_tags", ["tag group cannot contain more than 128 tags"]],
  ["request_body_not_allowed", ["request body is not allowed"]],
  ["tagger_unavailable", ["no tagger model is locked"]],
  ["tagger_folder_unavailable", ["the models folder is not available to the api"]],
];

// English replaces the API's words for these codes: bare status words, or words the gallery or the
// Models drawer already replaced with these messages.
const CHANGED: [code: string, errors: string[], english: string][] = [
  ["forbidden", ["forbidden"], "The admin token was rejected, or this page's host or origin is not allowed."],
  ["mask_unsupported_type", ["mask must be a PNG image"], "mask must be a valid PNG image"],
  ["admin_token_not_configured", ["admin token is not configured"], "The api has no admin token configured. Set WAIFU_ADMIN_TOKEN in .env and restart the api."],
  ["job_active", ["active"], "That job is still queued or running. Cancel it from the queue."],
  ["job_not_trashed", ["not trashed"], "That job is not in the trash."],
  ["job_not_queued", ["not queued"], "That job is no longer waiting in the queue."],
  ["unknown_model", ["unknown model"], "Unknown model."],
  ["model_busy", ["busy"], "Another operation is running."],
  ["model_already_present", ["already_present"], "That model is already present. Use Verify."],
  ["model_not_present", ["not_present"], "Download it first."],
  ["models_lock_stale", ["stale"], "The helper and the api read different model locks. Restart them (see the notice above) and try again."],
  ["helper_unreachable", ["helper unreachable"], "The download helper is unreachable."],
  ["helper_rejected", ["helper rejected the request"], "The helper rejected the api's token."],
  ["tagger_busy", ["another image is being analyzed"], "Another image is being analyzed. Try again in a moment."],
];

describe("API errors in English", () => {
  it("keep the API's own words wherever they were already good English", () => {
    for (const [code, errors, params] of KEPT) {
      expect(shown("en", new ApiError(400, errors, code, params)), code).toBe(errors.join(" "));
    }
  });

  it("change the API's words only for the listed codes, and every code is either kept or listed", () => {
    for (const [code, errors, english] of CHANGED) {
      expect(shown("en", new ApiError(400, errors, code)), code).toBe(english);
    }
    // internal_error has no text of its own and shows the fallback, as before.
    expect(shown("en", new ApiError(500, [], "internal_error"))).toBe("Request failed.");
    expect([...new Set([...KEPT, ...CHANGED].map(([code]) => code).concat("internal_error"))].sort()).toEqual(schemaCodes().sort());
  });
});
