import { describe, expect, it } from "vitest";
import { createTranslator } from "../i18n/translate";
import { gallerySectionLabel, gallerySections, localDay } from "./gallery/gallerySections";

// The tests run in Asia/Taipei (vite.config.ts), eight hours ahead of UTC with no daylight saving.
const NOW = new Date("2026-11-04T10:00:00+08:00");

function label(time: string, now = NOW, locale: "en" | "zh-Hant" = "en"): string {
  return gallerySectionLabel(localDay(time)!, now, locale, createTranslator(locale));
}

describe("gallery sections", () => {
  it("run in the time zone the vitest configuration fixes", () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe("Asia/Taipei");
    expect(new Date("2026-11-03T16:05:00Z").getDate()).toBe(4);
  });

  it("split tiles into runs of one local day in the order given, never reordering them, so a day out of order starts again", () => {
    const items = [
      { id: "a", at: "2026-11-04T09:00:00+08:00" },
      { id: "b", at: "2026-11-04T00:05:00+08:00" },
      { id: "c", at: "2026-11-03T23:55:00+08:00" },
      { id: "d", at: "2026-11-04T08:00:00+08:00" },
      { id: "e", at: "not a time" },
      { id: "f", at: "2025-11-03T12:00:00+08:00" },
    ];
    const sections = gallerySections(items, item => item.at);
    expect(sections.map(section => [section.key, section.items.map(item => item.id)])).toEqual([
      ["2026-11-4#0", ["a", "b"]],
      ["2026-11-3#0", ["c"]],
      // A tile without a readable time stays in the run before it.
      ["2026-11-4#1", ["d", "e"]],
      ["2025-11-3#0", ["f"]],
    ]);
    expect(sections.flatMap(section => section.items)).toEqual(items);
  });

  it("label today, yesterday, a date this year without its year and another year's with it, in English and Traditional Chinese", () => {
    expect(label("2026-11-04T09:00:00+08:00")).toBe("Today");
    expect(label("2026-11-03T12:00:00+08:00")).toBe("Yesterday");
    expect(label("2026-10-30T12:00:00+08:00")).toBe("Oct 30");
    expect(label("2025-11-03T12:00:00+08:00")).toBe("Nov 3, 2025");
    expect(label("2026-11-04T09:00:00+08:00", NOW, "zh-Hant")).toBe("今天");
    expect(label("2026-11-03T12:00:00+08:00", NOW, "zh-Hant")).toBe("昨天");
    expect(label("2026-10-30T12:00:00+08:00", NOW, "zh-Hant")).toBe("10月30日");
    expect(label("2025-11-03T12:00:00+08:00", NOW, "zh-Hant")).toBe("2025年11月3日");
  });

  it("take the local day, so a time just after local midnight that is still the day before in UTC is that local day", () => {
    // 00:05 on 4 November in Taipei is 16:05 on 3 November in UTC.
    expect(label("2026-11-03T16:05:00Z")).toBe("Today");
    expect(label("2026-11-02T16:05:00Z")).toBe("Yesterday");
    expect(label("2026-11-03T15:55:00Z")).toBe("Yesterday");
    // Across a new year, yesterday is last year's last day and the day before it carries its year.
    const newYear = new Date("2027-01-01T00:30:00+08:00");
    expect(label("2026-12-31T12:00:00+08:00", newYear)).toBe("Yesterday");
    expect(label("2026-12-30T12:00:00+08:00", newYear)).toBe("Dec 30, 2026");
  });
});
