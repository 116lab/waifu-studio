import { afterEach, describe, expect, it, vi } from "vitest";
import { en, type Catalog, type CatalogShape } from "./messages/en";
import type { PluralMessage } from "./messages/types";
import { zhHant } from "./messages/zh-Hant";
import { formatNotice, type Notice } from "./notice";
import { createTranslator, formatMessage } from "./translate";

const images = { one: "{count} image", other: "{count} images" };

type TypesEqual<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("formatMessage", () => {
  it("fills named placeholders from params", () => {
    expect(formatMessage("en", "{name} saved to {album}", { name: "Job", album: "Favorites" })).toBe(
      "Job saved to Favorites",
    );
  });

  it("selects the English plural form from count", () => {
    expect(formatMessage("en", images, { count: 1 })).toBe("1 image");
    expect(formatMessage("en", images, { count: 2 })).toBe("2 images");
  });

  it("selects the Traditional Chinese plural form with the zh-Hant plural rules", () => {
    const zhImages = { one: "單張圖片", other: "{count} 張圖片" };
    expect(formatMessage("zh-Hant", zhImages, { count: 1 })).toBe("1 張圖片");
    expect(formatMessage("zh-Hant", zhImages, { count: 3 })).toBe("3 張圖片");
  });

  it("formats numeric params for the locale and inserts string params unchanged", () => {
    expect(formatMessage("en", "{total} images", { total: 12345 })).toBe("12,345 images");
    expect(formatMessage("en", "Seed {seed}", { seed: "12345" })).toBe("Seed 12345");
    expect(formatMessage("en", images, { count: 12345 })).toBe("12,345 images");
  });

  it("formats numeric params with the number format of the active locale", () => {
    const numberFormat = vi.spyOn(Intl, "NumberFormat");
    expect(formatMessage("zh-Hant", "{total} 張圖片", { total: 12345 })).toBe("12,345 張圖片");
    expect(numberFormat).toHaveBeenCalledWith("zh-Hant");
    expect(numberFormat).not.toHaveBeenCalledWith("en");
  });

  it("leaves a placeholder visible when its param is missing", () => {
    expect(formatMessage("en", "Seed {seed} for {job}", { job: "abc" })).toBe("Seed {seed} for abc");
    expect(formatMessage("en", "Seed {seed}")).toBe("Seed {seed}");
    expect(formatMessage("en", images)).toBe("{count} images");
  });
});

describe("catalogs", () => {
  it("the Traditional Chinese catalog has exactly the English keys", () => {
    expect(Object.keys(zhHant).sort()).toEqual(Object.keys(en).sort());
  });

  it("a translated message must have the shape of its English message", () => {
    // The typecheck enforces this; the expect-error lines fail it if a mismatched shape is accepted.
    type Sample = CatalogShape<{ title: string; count: PluralMessage }>;
    const matching: Sample = { title: "標題", count: { one: "{count} 張", other: "{count} 張" } };
    const pluralForString: Sample = {
      // @ts-expect-error a plain-string message cannot be translated as a plural object
      title: { one: "標題", other: "標題" },
      count: { one: "{count} 張", other: "{count} 張" },
    };
    const stringForPlural: Sample = {
      title: "標題",
      // @ts-expect-error a plural message cannot be translated as a plain string
      count: "{count} 張",
    };
    // The real catalog type keeps the shape too: an English string message cannot become plural.
    // @ts-expect-error a plain-string message of the real catalog cannot be a plural object
    const realCatalogShape: Catalog["language.en"] = { one: "English", other: "English" };
    // The real catalog type is exactly the English-shaped catalog; any other type fails the typecheck.
    const catalogIsEnglishShaped: TypesEqual<Catalog, CatalogShape<typeof en>> = true;
    expect([matching, pluralForString, stringForPlural, realCatalogShape, catalogIsEnglishShaped]).toHaveLength(5);
  });

  it("translators read the catalog of their locale", () => {
    expect(createTranslator("en")("language.en")).toBe("English");
    expect(createTranslator("zh-Hant")("language.zh-Hant")).toBe("繁體中文");
  });
});

describe("formatNotice", () => {
  it("formats a kept notice with the translator it is given, nested notices included, and shows text as it is", () => {
    const notice: Notice = { key: "gallery.error.job", params: { job: "j1", error: { key: "albums.requestFailed" } } };
    expect(formatNotice(createTranslator("en"), notice)).toBe("j1: Album request failed.");
    expect(formatNotice(createTranslator("zh-Hant"), notice)).toBe("j1：相簿操作失敗。");
    expect(formatNotice(createTranslator("zh-Hant"), { text: "backend unavailable" })).toBe("backend unavailable");
  });
});
