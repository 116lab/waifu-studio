import { describe, expect, it } from "vitest";
import type { MessageKey } from "../../i18n";
import { catalogs } from "../../i18n/translate";
import {
  allMoeTags,
  categoryTags,
  MOE_CATEGORIES,
  MOE_GROUPS,
} from "./moeAttributes";

// An option's label in every offered language.
const labels = (key: MessageKey) => Object.values(catalogs).map((catalog) => {
  const message = catalog[key];
  return typeof message === "string" ? message : message.other;
});

// The age-cue guard keeps its cues as SHA-256 hashes, in the order the plain lists had, so the repository holds no
// cue as text. English cues are words or two-word phrases, compared by word boundary after lowercasing; Chinese cues
// are compared as substrings. A cue is added by hashing it (lowercase for English) and appending it to its list.
const AGE_CUE_HASHES_EN = new Set([
  "0b67579a10e1bdf91d85e65414dc38fcab9b973a97ab661a169a0813338ce7bd",
  "c55fd8a7f68dd354b6fa95d27909c4be931f56bdb28dc094cbfa1392f61ee0e1",
  "ddc9e669194254cef019a29d3619a2c16592e5d52e1a81e98b01bd52319149a3",
  "5c77d7fd8f51ed0c2a913e46326ff6d2ea2e95c8ecf1667c72eb72ccc3fc2b46",
  "dbba921ce20510210ee7db98e000ee32d0e17f5e93105707acc498d6f8ef5a7e",
  "d3c75401b551ed8d6d0bcb2e0e0fd89fed7a3c4d4cd85a122df90f9f5dbfdbf8",
  "d142bda3c12cdab2d45d2cf47617ec425ded55cd82b20a80d1f32089e3d4019a",
  "c81409883fdefbb3fffab99f37740b68280f21146319cb56caa3148ea307c7eb",
  "a3ca38ef0e8554b39ce6fd34b011f9aa197cda1f17e2b08b1816142c4bc67199",
  "345e24682c0e3ce8770a6c394c5476aa143bf3349ca5981785a144ada1b34095",
  "3c878984e139c21eb38531562f3ddc9c03e532de4d2549880a61ce6f7f4f8644",
  "9d11836c4f5c514ea86d07032e79ddd68e38a3370c62e53ccd316c8207f42973",
  "d1536bb85eb94923c74748958e0c02bbdcb3d56fdf296ebe9805e01ba6feeda2",
]);
const AGE_CUE_HASHES_ZH = new Set([
  "db0bae46bcdbf882f06619c34d2b81ad892dff5decc12167d8779bdd4c99142d",
  "f512f0e1cc7559963ff825f31ed7c8d39990b8f21932556f58e4ebaf127f7299",
  "4baa5092d94e97d31eed207dd4dcca5b9e4334a7870e7049ca35b720663185e1",
  "7646c5dc32d08dab50c0eabf558c5fb216f74f7ea9d19b365c202d95cc0da4cc",
  "705e7dfca0155da1ca8a7d508404dc2109b50f120209e0643fb5d9e70760f2aa",
  "6df1b0c4922802fd3899083087ebd9771721c32aafa1323043b7a1dce140362a",
  "88e5ff9c39ade798309e739a393e6fd09213ef09e7cf4c1a7546065af2034075",
  "4877acf85fb701487d9af0490bafd0c8d83062293dc3907e785f701c379b9048",
  "ea914864ff0201a5dbf30e64074ddea9a1ad95fc600e231a2ac97a230ea5008e",
  "b0e8d30ecc04b5524251d1d49c61dc4600a5ff4f408de3bfd5bea87595b29d4b",
  "7d44e852489b9fc7076527e1e4b221b6505d1967fcaf4c6b622605b3e9e43569",
  "62e4be542d7efe359aa49fb0e487df83a51755d1877e9e1dc51b8ff0ea8688b7",
  "b8c6d6cb55f598e746b6437121bf691748b78689c40452d388f6077d00f07fdc",
  "def0173ec2e72ea2c7ec872269b9ea0b2d634c92a2aeea96e3ef3e19a988ca85",
  "749ca46754901e09cb4d09c6070da7dc273286e7b117144473fe8525c2965b93",
  "28cf29f12f07926f7666e3ee2b4b8bad9519246b669fcad57b74d9bbce2f6c57",
  "cda16810ef7cf4b6652f03a803b3f8ac660d913189ebf107b82c57e7ffb5f15c",
  "7a4d075ee9c06dadf4ce03dbccbf3a91fd618600a101c2578c152ec6ad9528c6",
  "2cb0dcc1d33f86c951cefd4384fb62f873e78219cd5d6845e83ac233c734b244",
]);
const CUE_MAX_WORDS = 2;
const CUE_MAX_CHARS = 3;

const digests = new Map<string, string>();
const sha256 = async (text: string) => {
  const known = digests.get(text);
  if (known !== undefined) return known;
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  const digest = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  digests.set(text, digest);
  return digest;
};

const hasForbiddenWord = async (value: string) => {
  // Each run of letters is a word; a phrase is words that are one space apart.
  const runs = [...value.matchAll(/[a-z]+/gi)];
  for (let first = 0; first < runs.length; first += 1) {
    let phrase = "";
    for (let last = first; last < runs.length && last - first < CUE_MAX_WORDS; last += 1) {
      const run = runs[last]!;
      if (last > first) {
        const previous = runs[last - 1]!;
        if (value.slice(previous.index + previous[0].length, run.index) !== " ") break;
        phrase += " ";
      }
      phrase += run[0].toLowerCase();
      if (AGE_CUE_HASHES_EN.has(await sha256(phrase))) return true;
    }
  }
  const characters = Array.from(value);
  for (let start = 0; start < characters.length; start += 1) {
    for (let length = 1; length <= CUE_MAX_CHARS && start + length <= characters.length; length += 1) {
      if (AGE_CUE_HASHES_ZH.has(await sha256(characters.slice(start, start + length).join("")))) return true;
    }
  }
  return false;
};

describe("MoePalette data guards", () => {
  it("keeps the palette data structurally valid and free of age cues", async () => {
    const tags = allMoeTags(MOE_CATEGORIES);
    const normalizedTags = tags.map(({ tag }) => tag.trim().toLowerCase());
    expect(new Set(normalizedTags).size).toBe(tags.length);

    expect(MOE_GROUPS).toHaveLength(3);
    expect(MOE_CATEGORIES).toHaveLength(8);
    expect(tags.length).toBeGreaterThanOrEqual(180);

    const categoryIds = MOE_CATEGORIES.map(({ id }) => id);
    const sectionIds = MOE_CATEGORIES.flatMap(({ sections }) => sections.map(({ id }) => id));
    expect(new Set(categoryIds).size).toBe(categoryIds.length);
    expect(new Set(sectionIds).size).toBe(sectionIds.length);

    for (const category of MOE_CATEGORIES) {
      expect(MOE_GROUPS.some((group) => group.id === category.group)).toBe(true);
      for (const section of category.sections) {
        for (const [index] of Object.keys(catalogs).entries()) {
          const shown = section.tags.map(({ labelKey }) => labels(labelKey)[index]!.trim().toLowerCase());
          expect(shown.every(Boolean)).toBe(true);
          expect(new Set(shown).size).toBe(shown.length);
        }
      }
    }
    for (const group of MOE_GROUPS) {
      expect(MOE_CATEGORIES.some((category) => category.group === group.id)).toBe(true);
    }

    const exclusiveGroups = new Map<string, number>();
    for (const tag of tags) {
      expect(tag.tag).toBe(tag.tag.trim());
      expect(tag.tag).toBe(tag.tag.toLowerCase());
      expect(tag.tag).not.toMatch(/[,\r\n]/);
      if (tag.exclusiveGroup) {
        exclusiveGroups.set(tag.exclusiveGroup, (exclusiveGroups.get(tag.exclusiveGroup) ?? 0) + 1);
      }
      if (tag.relaxedBy) {
        expect(normalizedTags).toContain(tag.relaxedBy.trim().toLowerCase());
      }
    }
    expect([...exclusiveGroups.values()].every((count) => count >= 2)).toBe(true);

    for (const category of MOE_CATEGORIES) {
      for (const tag of categoryTags(category)) {
        expect(await hasForbiddenWord(tag.tag), tag.tag).toBe(false);
        for (const label of labels(tag.labelKey)) expect(await hasForbiddenWord(label), label).toBe(false);
      }
    }
    // Group, category and section names and the notes are shown as prominently as the labels.
    const titleKeys = [
      ...MOE_GROUPS.map(({ nameKey }) => nameKey),
      ...MOE_CATEGORIES.flatMap(({ nameKey, noteKey, sections }) => [
        nameKey, ...(noteKey ? [noteKey] : []),
        ...sections.flatMap((section) => [section.nameKey, ...(section.noteKey ? [section.noteKey] : [])]),
      ]),
    ];
    for (const key of titleKeys) {
      for (const title of labels(key)) expect(await hasForbiddenWord(title), title).toBe(false);
    }
  });
});

const REMOVED_TAGS = [
  "very long braid", "empty eyes", "constricted pupils", "narrowed eyes", "messy hair", "collar",
  "surgical mask", "hat", "beret", "witch hat",
];
// Left out on purpose. The two the owner kept out on 2026-11-15 are held by the age-cue guard, which no offered tag
// may meet; kogal is out by the owner's answer 「不加，只加 gyaru」 and only this list holds it; the rest are not live
// tags, are excluded, or are an alias.
const NEVER_OFFERED = [
  "kogal", "mesugaki", "himedere", "bokukko", "genki", "menhera", "ojou-sama", "succubus",
];

const tagsByName = () => new Map(allMoeTags(MOE_CATEGORIES).map((tag) => [tag.tag, tag]));
const sectionOf = (tag: string) => MOE_CATEGORIES.flatMap((category) => category.sections)
  .find((section) => section.tags.some((entry) => entry.tag === tag));
const sectionTags = (id: string) => MOE_CATEGORIES.flatMap((category) => category.sections)
  .find((section) => section.id === id)!.tags.map(({ tag }) => tag);
const sectionIdsOf = (categoryId: string) => MOE_CATEGORIES.find(({ id }) => id === categoryId)!.sections.map(({ id }) => id);

describe("MoePalette fixed-trait additions", () => {
  it("offers each added tag once, in the section the list names or the one the coordinator chose", () => {
    const added: Record<string, string[]> = {
      hair_effects: ["split-color hair"],
      hair_side_up: ["two side up", "one side up"],
      hair_braids_buns: ["single hair bun", "single side bun", "cone hair bun", "braided bun", "hair rings", "crown braid", "low twin braids"],
      hair_twintails: ["quad tails"],
      hair_texture: ["asymmetrical hair", "blunt ends", "bowl cut"],
      hair_front: ["hair behind ear", "bangs pinned back", "hair pulled back"],
      hair_front_length: ["single sidelock"],
      eye_color_effects: ["two-tone eyes"],
      eye_pupils: ["cross-shaped pupils", "x-shaped pupils"],
      eye_lashes: ["white eyelashes", "red eyeshadow", "pink eyeshadow", "purple eyeshadow", "mascara"],
      traits_face: [
        "bags under eyes", "facial mark", "whisker markings", "forehead mark", "scar on face", "scar across eye",
        "mole under each eye", "mole above mouth", "mole on neck", "mole on thigh", "thick lips", "pink lips", "black lips",
      ],
      traits_makeup: ["black nails", "red nails", "pink nails", "long fingernails", "toenail polish"],
      traits_species: [
        "elf", "dark elf", "cat girl", "fox girl", "dog girl", "wolf girl", "rabbit girl", "dragon girl", "demon girl",
        "oni", "vampire", "angel", "kitsune",
      ],
      traits_ears: ["sheep horns", "single horn", "curled horns", "long pointy ears"],
      traits_tails: ["multiple tails", "mouse tail", "horse tail", "mini wings", "low wings"],
      body_proportions: ["abs", "thigh gap"],
      body_skin: ["dark-skinned female", "very dark skin", "colored skin", "blue skin", "grey skin", "tanlines"],
      personality_types: ["gyaru", "chuunibyou"],
      traits_hair_accessories: [
        "hairpin", "hair stick", "kanzashi", "hair tubes", "hair beads", "hair bell", "star hair ornament",
        "heart hair ornament", "crescent hair ornament", "rabbit hair ornament", "frilled hairband", "tiara", "mini crown",
      ],
      traits_headwear: ["red-framed eyewear", "black-framed eyewear", "rimless eyewear", "under-rim eyewear", "monocle"],
      traits_jewelry: ["stud earrings", "hoop earrings", "earclip", "ear ornament", "bracelet", "ring", "anklet", "wedding ring"],
    };
    for (const [section, tags] of Object.entries(added)) {
      for (const tag of tags) expect(sectionOf(tag)?.id, tag).toBe(section);
    }
    const all = allMoeTags(MOE_CATEGORIES).map(({ tag }) => tag);
    expect(new Set(all).size).toBe(all.length);
  });

  it("places the new sections in the existing order", () => {
    expect(sectionIdsOf("hair_style")).toEqual([
      "hair_front", "hair_twintails", "hair_ponytails", "hair_side_up", "hair_braids_buns", "hair_back_other", "hair_texture",
    ]);
    expect(sectionIdsOf("traits")).toEqual([
      "traits_ears", "traits_tails", "traits_species", "traits_face", "traits_makeup", "traits_hair_accessories",
      "traits_headwear", "traits_neck", "traits_jewelry",
    ]);
    expect(sectionIdsOf("body")).toEqual(["body_proportions", "body_build", "body_bust", "body_breast_shape", "body_skin"]);
  });

  it("keeps the exclusive groups of side up, skin and the legacy hair colours", () => {
    const tags = tagsByName();
    const group = (name: string) => tags.get(name)?.exclusiveGroup;
    expect(group("two side up")).toBe("side_up_style");
    expect(group("one side up")).toBe("side_up_style");
    for (const skin of ["pale skin", "tan", "dark skin", "dark-skinned female", "very dark skin", "blue skin", "grey skin"]) {
      expect(group(skin), skin).toBe("body_skin");
    }
    // Not exclusive: it names no colour, so it can sit beside one of the colours above.
    expect(group("colored skin")).toBeUndefined();
    expect(group("tanlines")).toBeUndefined();
    expect(group("split-color hair")).toBeUndefined();
  });

  it("lists the legacy hair colours last in the hair colour group, silver and light blue first, each labelled legacy", () => {
    const names = sectionTags("hair_color");
    expect(names.slice(-6)).toEqual([
      "silver hair", "light blue hair", "dark blue hair", "light purple hair", "platinum blonde hair", "light brown hair",
    ]);
    expect(names.slice(0, 12)).toEqual([
      "black hair", "brown hair", "blonde hair", "red hair", "orange hair", "pink hair",
      "purple hair", "blue hair", "aqua hair", "green hair", "grey hair", "white hair",
    ]);
    const tags = tagsByName();
    for (const name of names) expect(tags.get(name)?.exclusiveGroup, name).toBe("hair_color");
    for (const name of names.slice(-6)) {
      const [english, chinese] = labels(tags.get(name)!.labelKey);
      expect(english, name).toMatch(/ \(legacy\)$/);
      expect(chinese, name).toMatch(/（舊版）$/);
    }
    for (const name of names.slice(0, 12)) {
      for (const label of labels(tags.get(name)!.labelKey)) expect(label, name).not.toMatch(/legacy|舊版/);
    }
  });

  it("no longer offers the removed tags or the tags the owner ruled out", async () => {
    const offered = new Set(allMoeTags(MOE_CATEGORIES).map(({ tag }) => tag));
    for (const tag of [...REMOVED_TAGS, ...NEVER_OFFERED]) expect(offered.has(tag), tag).toBe(false);
    for (const tag of offered) expect(await hasForbiddenWord(tag), tag).toBe(false);
    // Hats are clothing, so headwear holds eyewear and headphones only.
    expect(sectionTags("traits_headwear")).toEqual([
      "glasses", "semi-rimless eyewear", "round eyewear", "sunglasses", "eyewear on head",
      "red-framed eyewear", "black-framed eyewear", "rimless eyewear", "under-rim eyewear", "monocle",
      "headphones", "cat ear headphones",
    ]);
    // The tags that stay are kept, with the note that goes with them.
    for (const tag of ["choker", "ribbon choker", "dandere", "kuudere", "pixie cut", "pointy breasts", "broad shoulders", "braid"]) {
      expect(offered.has(tag), tag).toBe(true);
    }
  });

  it("gives every tag a label in every catalog, different in Traditional Chinese, and every label key belongs to a tag", () => {
    const all = allMoeTags(MOE_CATEGORIES);
    for (const [language, catalog] of Object.entries(catalogs)) {
      for (const tag of all) {
        const message = catalog[tag.labelKey];
        const label = typeof message === "string" ? message : message?.other;
        expect(label?.trim(), `${language}: ${tag.tag}`).toBeTruthy();
      }
    }
    for (const tag of all) {
      const [english, chinese] = labels(tag.labelKey);
      expect(chinese, tag.tag).not.toBe(english);
      expect(chinese, tag.tag).not.toMatch(/[A-Za-z]{2,}/);
    }
    const labelled = new Set(all.map(({ labelKey }) => labelKey));
    for (const [language, catalog] of Object.entries(catalogs)) {
      const orphans = Object.keys(catalog).filter((key) => key.startsWith("palette.tag.") && !labelled.has(key as MessageKey));
      expect(orphans, language).toEqual([]);
    }
  });

  it("shows each note's exact text in both catalogs, naming the chips as they are shown", () => {
    const sections = MOE_CATEGORIES.flatMap((category) => category.sections);
    const noted = Object.fromEntries(sections.filter(({ noteKey }) => noteKey).map(({ id, noteKey }) => [id, labels(noteKey!)]));
    const expected: Record<string, [string, string]> = {
      hair_color: [
        "Colours marked (legacy) are old tags that have since been merged into Grey, Blue, Purple, Blonde and Brown hair. Models mostly learned them before the merge, so they still work. Silver and Light Blue are the most used.",
        "標示（舊版）的是已被棄用的舊標籤，現已併入灰髮、藍髮、紫髮、金髮與棕髮。模型多半在棄用前學過，所以仍然有效；其中銀髮與淺藍髮最常用。",
      ],
      hair_braids_buns: [
        "There is no Very long braid option: pick Braid here and Very Long on the Hair Length tab instead.",
        "沒有「超長辮子」這個選項：請在這裡選「辮子」，再到「髮長」分頁選「超長髮」。",
      ],
      hair_texture: ["The effect of Pixie Cut is unverified.", "「俏麗短髮」的效果尚未驗證。"],
      personality_types: ["The effect of Kuudere and Dandere is weak.", "「冷嬌」與「默嬌」的效果很弱。"],
      traits_face: [
        "Facial Scar and Scar Across Eye are fixed design marks of the character, not fresh wounds.",
        "「臉上疤痕」與「橫過眼睛的疤」是角色固定的設計記號，不是新傷。",
      ],
      traits_jewelry: [
        "Wedding Ring suggests a married story in every picture; use it only if the character is married by design.",
        "「婚戒」會帶出已婚的故事；只在角色設定本來就已婚時使用。",
      ],
      body_proportions: ["The effect of Broad Shoulders is unverified.", "「寬肩」的效果尚未驗證。"],
      body_breast_shape: ["The effect of Pointy is unverified.", "「胸型尖挺」的效果尚未驗證。"],
      body_skin: [
        "Dark-Skinned Female is the main tag for a woman's dark skin and Dark is the general one: prefer Dark-Skinned Female for a woman and Dark otherwise. They replace each other and are never combined. Colored Skin does not replace the others: use it together with Blue Skin or Grey Skin. Tan Lines show only where the skin is exposed, for example with swimwear or bare shoulders.",
        "「深膚色（女性）」是女性深膚色的主要標籤，「深膚色」是通用標籤：畫女性時優先選前者，其他情況選後者。兩者會互相取代，不會同時使用。「奇幻膚色」不會取代其他選項，可以和「藍色皮膚」或「灰色皮膚」一起用。「曬痕」只會出現在露出皮膚的地方，例如穿泳裝或露肩時。",
      ],
    };
    // The sections that have a note, with nothing else added or dropped, except the older hair length and eye colour notes.
    expect(Object.keys(noted).filter((id) => !["hair_length", "eye_color_effects"].includes(id)).sort()).toEqual(Object.keys(expected).sort());
    for (const [id, text] of Object.entries(expected)) expect(noted[id], id).toEqual(text);
    // Every chip a Chinese note quotes is a label or a tab that is shown; the removed very long braid is the one exception.
    const shown = new Set([
      ...allMoeTags(MOE_CATEGORIES).map(({ labelKey }) => labels(labelKey)[1]),
      ...MOE_CATEGORIES.map(({ nameKey }) => labels(nameKey)[1]),
    ]);
    for (const [id, [, chinese]] of Object.entries(noted)) {
      for (const [, quoted] of chinese.matchAll(/「([^」]+)」/g)) {
        if (quoted !== "超長辮子") expect(shown.has(quoted!), `${id}: 「${quoted}」`).toBe(true);
      }
    }
  });

  it("names in each note, in both languages, the chips that the note is about, as those chips are shown", () => {
    const sections = MOE_CATEGORIES.flatMap((category) => category.sections);
    const tags = tagsByName();
    // The chips each note speaks of. A legacy colour is named without its (legacy) mark.
    const named: Record<string, string[]> = {
      hair_color: ["grey hair", "blue hair", "purple hair", "blonde hair", "brown hair", "silver hair", "light blue hair"],
      hair_braids_buns: ["braid", "very long hair"],
      hair_texture: ["pixie cut"],
      personality_types: ["kuudere", "dandere"],
      traits_face: ["scar on face", "scar across eye"],
      traits_jewelry: ["wedding ring"],
      body_proportions: ["broad shoulders"],
      body_breast_shape: ["pointy breasts"],
      body_skin: ["dark-skinned female", "dark skin", "colored skin", "blue skin", "grey skin", "tanlines"],
    };
    const shownName = (label: string) => label.replace(/ \(legacy\)$/, "").replace(/（舊版）$/, "");
    for (const [id, tagNames] of Object.entries(named)) {
      const note = labels(sections.find((section) => section.id === id)!.noteKey!);
      for (const tag of tagNames) {
        const chip = labels(tags.get(tag)!.labelKey);
        for (const [index, language] of ["en", "zh-Hant"].entries()) {
          expect(note[index], `${id} (${language}) names ${tag}`).toContain(shownName(chip[index]!));
        }
      }
    }
  });

  it("keeps elf and pixie cut apart in a Traditional Chinese search, and lets only horse tail share 馬尾 with the ponytail hairstyles", () => {
    const withText = (text: string) => allMoeTags(MOE_CATEGORIES)
      .filter(({ labelKey }) => labels(labelKey)[1]!.includes(text)).map(({ tag }) => tag);
    // A search for 馬尾 finds the ponytail and twintail hairstyles and, as the one other result, horse tail, whose
    // label is 馬尾巴 like 貓尾巴 and 狐狸尾巴; each result names its own section, so that is harmless.
    for (const tag of withText("馬尾")) {
      expect(tag === "horse tail" ? ["traits_tails"] : ["hair_twintails", "hair_ponytails"], tag).toContain(sectionOf(tag)!.id);
    }
    expect(withText("馬尾")).toContain("horse tail");
    // Only the elf and the dark elf have 精靈 in their label, so pixie cut no longer answers a search for it.
    expect(withText("精靈").sort()).toEqual(["dark elf", "elf"]);
    // No two tags of the whole palette share a Traditional Chinese label (exact duplicates, not substrings).
    const all = allMoeTags(MOE_CATEGORIES).map(({ labelKey }) => labels(labelKey)[1]);
    expect(new Set(all).size).toBe(all.length);
  });
});
