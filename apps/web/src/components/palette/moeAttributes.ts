import type { MessageKey } from "../../i18n";
import { splitPromptItems } from "../character/promptMarker";

/** The part of a catalog key after `Prefix`, for every key that starts with it. */
type KeySuffix<Prefix extends string> = MessageKey extends infer Key
  ? Key extends `${Prefix}${infer Suffix}` ? Suffix : never
  : never;

/**
 * A palette tag, which is also the end of its label key: a tag without a label in the catalogs
 * fails typecheck, so every option shows a translated label. The tag itself goes into the prompt.
 */
export type PaletteTag = KeySuffix<"palette.tag.">;

export type MoeTag = {
  tag: string;
  labelKey: MessageKey;
  exclusiveGroup?: string;
  relaxedBy?: string;
};

export type MoeSection = {
  id: string;
  nameKey: MessageKey;
  noteKey?: MessageKey;
  tags: MoeTag[];
};

export type MoeCategory = {
  id: string;
  nameKey: MessageKey;
  group: string;
  noteKey?: MessageKey;
  sections: MoeSection[];
};

export type MoeGroup = { id: string; nameKey: MessageKey };
type RawTag = readonly [PaletteTag] | readonly [PaletteTag, string];
type RawSection = { id: KeySuffix<"palette.section.">; note?: MessageKey; relaxedBy?: string; tags: readonly RawTag[] };
type RawCategory = { id: KeySuffix<"palette.category.">; group: KeySuffix<"palette.group.">; note?: MessageKey; sections: readonly RawSection[] };
type RawData = { groups: readonly { id: KeySuffix<"palette.group."> }[]; categories: readonly RawCategory[] };

const PALETTE_DATA: RawData = {
  groups: [{ id: "hair" }, { id: "face" }, { id: "character" }],
  categories: [
    {
      id: "hair_color", group: "hair",
      sections: [
        {
          id: "hair_color", note: "palette.sectionNote.hair_color",
          tags: [
            ["black hair", "hair_color"],
            ["brown hair", "hair_color"],
            ["blonde hair", "hair_color"],
            ["red hair", "hair_color"],
            ["orange hair", "hair_color"],
            ["pink hair", "hair_color"],
            ["purple hair", "hair_color"],
            ["blue hair", "hair_color"],
            ["aqua hair", "hair_color"],
            ["green hair", "hair_color"],
            ["grey hair", "hair_color"],
            ["white hair", "hair_color"],
            ["silver hair", "hair_color"],
            ["light blue hair", "hair_color"],
            ["dark blue hair", "hair_color"],
            ["light purple hair", "hair_color"],
            ["platinum blonde hair", "hair_color"],
            ["light brown hair", "hair_color"],
          ],
        },
        {
          id: "hair_effects",
          tags: [
            ["two-tone hair"],
            ["split-color hair"],
            ["multicolored hair"],
            ["gradient hair"],
            ["streaked hair"],
            ["colored inner hair"],
            ["colored tips"],
          ],
        },
      ],
    },
    {
      id: "hair_length", group: "hair",
      sections: [
        {
          id: "hair_length", note: "palette.sectionNote.hair_length",
          tags: [
            ["very short hair", "hair_length"],
            ["short hair", "hair_length"],
            ["medium hair", "hair_length"],
            ["long hair", "hair_length"],
            ["very long hair", "hair_length"],
            ["absurdly long hair", "hair_length"],
          ],
        },
        {
          id: "hair_front_length",
          tags: [
            ["long bangs"],
            ["short bangs"],
            ["long sidelocks"],
            ["single sidelock"],
          ],
        },
      ],
    },
    {
      id: "hair_style", group: "hair",
      sections: [
        {
          id: "hair_front",
          tags: [
            ["blunt bangs"],
            ["swept bangs"],
            ["parted bangs"],
            ["asymmetrical bangs"],
            ["braided bangs"],
            ["crossed bangs"],
            ["diagonal bangs"],
            ["hair between eyes"],
            ["hair over one eye"],
            ["hair over eyes"],
            ["sidelocks"],
            ["hair intakes"],
            ["curtained hair"],
            ["hair flaps"],
            ["hair ears"],
            ["hair behind ear"],
            ["bangs pinned back"],
            ["hair pulled back"],
          ],
        },
        {
          id: "hair_twintails",
          tags: [
            ["twintails", "twintails_style"],
            ["short twintails", "twintails_style"],
            ["low twintails"],
            ["quad tails"],
          ],
        },
        {
          id: "hair_ponytails",
          tags: [
            ["ponytail", "ponytail_style"],
            ["short ponytail", "ponytail_style"],
            ["high ponytail"],
            ["low ponytail"],
            ["side ponytail"],
            ["braided ponytail"],
          ],
        },
        {
          id: "hair_side_up",
          tags: [
            ["two side up", "side_up_style"],
            ["one side up", "side_up_style"],
          ],
        },
        {
          id: "hair_braids_buns", note: "palette.sectionNote.hair_braids_buns",
          tags: [
            ["twin braids"],
            ["braid"],
            ["single braid"],
            ["side braid"],
            ["crown braid"],
            ["low twin braids"],
            ["hair bun"],
            ["double bun"],
            ["single hair bun"],
            ["single side bun"],
            ["cone hair bun"],
            ["braided bun"],
            ["hair rings"],
            ["half updo"],
          ],
        },
        {
          id: "hair_back_other",
          tags: [
            ["low-tied long hair"],
            ["hair over shoulder"],
            ["twin drills"],
            ["hair down"],
            ["hair up"],
          ],
        },
        {
          id: "hair_texture", note: "palette.sectionNote.hair_texture",
          tags: [
            ["straight hair"],
            ["wavy hair"],
            ["curly hair"],
            ["drill hair"],
            ["spiked hair"],
            ["ringlets"],
            ["bob cut"],
            ["hime cut"],
            ["pixie cut"],
            ["wolf cut"],
            ["asymmetrical hair"],
            ["blunt ends"],
            ["bowl cut"],
          ],
        },
      ],
    },
    {
      id: "eye_color", group: "face",
      sections: [
        {
          id: "eye_color", relaxedBy: "heterochromia",
          tags: [
            ["blue eyes", "eye_color"],
            ["aqua eyes", "eye_color"],
            ["green eyes", "eye_color"],
            ["yellow eyes", "eye_color"],
            ["orange eyes", "eye_color"],
            ["red eyes", "eye_color"],
            ["pink eyes", "eye_color"],
            ["purple eyes", "eye_color"],
            ["brown eyes", "eye_color"],
            ["black eyes", "eye_color"],
            ["grey eyes", "eye_color"],
          ],
        },
        {
          id: "eye_color_effects", note: "palette.sectionNote.eye_color_effects",
          tags: [
            ["heterochromia"],
            ["glowing eyes"],
            ["gradient eyes"],
            ["multicolored eyes"],
            ["two-tone eyes"],
          ],
        },
      ],
    },
    {
      id: "eye_shape", group: "face",
      sections: [
        {
          id: "eye_shape",
          tags: [
            ["tareme", "eye_tilt"],
            ["tsurime", "eye_tilt"],
            ["sanpaku"],
          ],
        },
        {
          id: "eye_pupils",
          tags: [
            ["star-shaped pupils"],
            ["slit pupils"],
            ["cross-shaped pupils"],
            ["x-shaped pupils"],
            ["ringed eyes"],
            ["sparkling eyes"],
            ["bright pupils"],
          ],
        },
        {
          id: "eye_lashes",
          tags: [
            ["long eyelashes"],
            ["thick eyelashes"],
            ["colored eyelashes"],
            ["white eyelashes"],
            ["eyeliner"],
            ["eyeshadow"],
            ["red eyeshadow"],
            ["pink eyeshadow"],
            ["purple eyeshadow"],
            ["mascara"],
            ["thick eyebrows"],
            ["short eyebrows"],
          ],
        },
      ],
    },
    {
      id: "personality", group: "character", note: "palette.categoryNote.personality",
      sections: [
        {
          id: "personality_types", note: "palette.sectionNote.personality_types",
          tags: [
            ["tsundere"],
            ["kuudere"],
            ["dandere"],
            ["yandere"],
            ["tomboy"],
            ["gyaru"],
            ["chuunibyou"],
          ],
        },
      ],
    },
    {
      id: "traits", group: "character",
      sections: [
        {
          id: "traits_ears",
          tags: [
            ["cat ears"],
            ["fox ears"],
            ["wolf ears"],
            ["dog ears"],
            ["rabbit ears"],
            ["animal ears"],
            ["animal ear fluff"],
            ["horse ears"],
            ["mouse ears"],
            ["bear ears"],
            ["pointy ears"],
            ["horns"],
            ["demon horns"],
            ["dragon horns"],
            ["sheep horns"],
            ["single horn"],
            ["curled horns"],
            ["long pointy ears"],
          ],
        },
        {
          id: "traits_tails",
          tags: [
            ["tail"],
            ["cat tail"],
            ["fox tail"],
            ["wolf tail"],
            ["dog tail"],
            ["rabbit tail"],
            ["demon tail"],
            ["dragon tail"],
            ["wings"],
            ["angel wings"],
            ["demon wings"],
            ["bat wings"],
            ["dragon wings"],
            ["fairy wings"],
            ["head wings"],
            ["halo"],
            ["multiple tails"],
            ["mouse tail"],
            ["horse tail"],
            ["mini wings"],
            ["low wings"],
          ],
        },
        {
          id: "traits_species",
          tags: [
            ["elf"],
            ["dark elf"],
            ["cat girl"],
            ["fox girl"],
            ["dog girl"],
            ["wolf girl"],
            ["rabbit girl"],
            ["dragon girl"],
            ["demon girl"],
            ["oni"],
            ["vampire"],
            ["angel"],
            ["kitsune"],
          ],
        },
        {
          id: "traits_face", note: "palette.sectionNote.traits_face",
          tags: [
            ["fang"],
            ["sharp teeth"],
            ["freckles"],
            ["mole"],
            ["mole under eye"],
            ["mole under mouth"],
            ["mole on breast"],
            ["ahoge"],
            ["heart ahoge"],
            ["antenna hair"],
            ["eyepatch"],
            ["bandaid on face"],
            ["bags under eyes"],
            ["facial mark"],
            ["whisker markings"],
            ["forehead mark"],
            ["scar on face"],
            ["scar across eye"],
            ["mole under each eye"],
            ["mole above mouth"],
            ["mole on neck"],
            ["mole on thigh"],
            ["thick lips"],
            ["pink lips"],
            ["black lips"],
          ],
        },
        {
          id: "traits_makeup",
          tags: [
            ["makeup"],
            ["lipstick"],
            ["red lips"],
            ["nail polish"],
            ["black nails"],
            ["red nails"],
            ["pink nails"],
            ["long fingernails"],
            ["toenail polish"],
          ],
        },
        {
          id: "traits_hair_accessories",
          tags: [
            ["hair ribbon"],
            ["hairclip"],
            ["hair bow"],
            ["hairband"],
            ["headband"],
            ["hair flower"],
            ["scrunchie"],
            ["hair scrunchie"],
            ["hair tie"],
            ["hair ornament"],
            ["x hair ornament"],
            ["hair bobbles"],
            ["hairpin"],
            ["hair stick"],
            ["kanzashi"],
            ["hair tubes"],
            ["hair beads"],
            ["hair bell"],
            ["star hair ornament"],
            ["heart hair ornament"],
            ["crescent hair ornament"],
            ["rabbit hair ornament"],
            ["frilled hairband"],
            ["tiara"],
            ["mini crown"],
          ],
        },
        {
          id: "traits_headwear",
          tags: [
            ["glasses"],
            ["semi-rimless eyewear"],
            ["round eyewear"],
            ["sunglasses"],
            ["eyewear on head"],
            ["red-framed eyewear"],
            ["black-framed eyewear"],
            ["rimless eyewear"],
            ["under-rim eyewear"],
            ["monocle"],
            ["headphones"],
            ["cat ear headphones"],
          ],
        },
        {
          id: "traits_neck",
          tags: [
            ["choker"],
            ["ribbon choker"],
            ["bell"],
            ["necklace"],
            ["pendant"],
            ["scarf"],
          ],
        },
        {
          id: "traits_jewelry", note: "palette.sectionNote.traits_jewelry",
          tags: [
            ["earrings"],
            ["stud earrings"],
            ["hoop earrings"],
            ["earclip"],
            ["ear ornament"],
            ["bracelet"],
            ["ring"],
            ["anklet"],
            ["wedding ring"],
          ],
        },
      ],
    },
    {
      id: "body", group: "character",
      sections: [
        {
          id: "body_proportions", note: "palette.sectionNote.body_proportions",
          tags: [
            ["tall female"],
            ["long legs"],
            ["wide hips"],
            ["narrow waist"],
            ["thick thighs"],
            ["broad shoulders"],
            ["abs"],
            ["thigh gap"],
          ],
        },
        {
          id: "body_build",
          tags: [
            ["skinny"],
            ["toned"],
            ["muscular female"],
            ["curvy"],
            ["plump"],
            ["mature female"],
          ],
        },
        {
          id: "body_bust",
          tags: [
            ["small breasts", "body_bust"],
            ["medium breasts", "body_bust"],
            ["large breasts", "body_bust"],
            ["huge breasts", "body_bust"],
            ["gigantic breasts", "body_bust"],
          ],
        },
        {
          id: "body_breast_shape", note: "palette.sectionNote.body_breast_shape",
          tags: [
            ["perky breasts", "breast_lift"],
            ["sagging breasts", "breast_lift"],
            ["pointy breasts"],
          ],
        },
        {
          id: "body_skin", note: "palette.sectionNote.body_skin",
          tags: [
            ["pale skin", "body_skin"],
            ["tan", "body_skin"],
            ["dark skin", "body_skin"],
            ["dark-skinned female", "body_skin"],
            ["very dark skin", "body_skin"],
            ["blue skin", "body_skin"],
            ["grey skin", "body_skin"],
            ["colored skin"],
            ["tanlines"],
          ],
        },
      ],
    },
  ],
};

export const MOE_GROUPS: MoeGroup[] = PALETTE_DATA.groups.map(({ id }) => ({ id, nameKey: `palette.group.${id}` }));

export const MOE_CATEGORIES: MoeCategory[] = PALETTE_DATA.categories.map((category) => ({
  id: category.id,
  nameKey: `palette.category.${category.id}`,
  group: category.group,
  ...(category.note ? { noteKey: category.note } : {}),
  sections: category.sections.map((section) => ({
    id: section.id,
    nameKey: `palette.section.${section.id}`,
    ...(section.note ? { noteKey: section.note } : {}),
    tags: section.tags.map(([tag, exclusiveGroup]) => ({
      tag,
      labelKey: `palette.tag.${tag}`,
      ...(exclusiveGroup ? { exclusiveGroup } : {}),
      ...(section.relaxedBy && exclusiveGroup ? { relaxedBy: section.relaxedBy } : {}),
    })),
  })),
}));

export function categoryTags(category: MoeCategory): MoeTag[] {
  return category.sections.flatMap((section) => section.tags);
}

export function allMoeTags(categories: readonly MoeCategory[]): MoeTag[] {
  return categories.flatMap(categoryTags);
}

export function cleanTagToken(token: string): string {
  let cleaned = token.trim();
  cleaned = cleaned.replace(/^[\(\[{]+/, "").replace(/[\)\]}]+$/, "").trim();
  cleaned = cleaned.replace(/:[0-9.]+\s*$/, "").trim();
  cleaned = cleaned.replace(/^[\(\[{]+/, "").replace(/[\)\]}]+$/, "").trim();
  return cleaned.toLowerCase();
}

/** The prompt's tags; a bracketed group such as `(red hair, long hair:1.2)` is one tag. */
export function parsePromptTags(prompt: string): string[] {
  return splitPromptItems(prompt);
}

export function isTagActive(prompt: string, tag: string): boolean {
  const normalizedTarget = tag.trim().toLowerCase();
  return parsePromptTags(prompt).some((token) => cleanTagToken(token) === normalizedTarget);
}

export function toggleMoeTag(
  currentPrompt: string,
  targetTag: MoeTag,
  categories: readonly MoeCategory[] = MOE_CATEGORIES,
): string {
  const currentTokens = parsePromptTags(currentPrompt);
  const normalizedTarget = targetTag.tag.trim().toLowerCase();
  const isCurrentlyActive = currentTokens.some((token) => cleanTagToken(token) === normalizedTarget);
  if (isCurrentlyActive) {
    return currentTokens.filter((token) => cleanTagToken(token) !== normalizedTarget).join(", ");
  }
  const relaxed = targetTag.relaxedBy !== undefined && currentTokens.some(
    (token) => cleanTagToken(token) === targetTag.relaxedBy!.trim().toLowerCase(),
  );
  if (targetTag.exclusiveGroup && !relaxed) {
    const sameGroupTags = new Set(allMoeTags(categories)
      .filter((tag) => tag.exclusiveGroup === targetTag.exclusiveGroup)
      .map((tag) => tag.tag.toLowerCase()));
    let replaced = false;
    const result: string[] = [];
    for (const token of currentTokens) {
      if (sameGroupTags.has(cleanTagToken(token))) {
        if (!replaced) { result.push(targetTag.tag); replaced = true; }
      } else {
        result.push(token);
      }
    }
    if (!replaced) result.push(targetTag.tag);
    return result.join(", ");
  }
  currentTokens.push(targetTag.tag);
  return currentTokens.join(", ");
}
