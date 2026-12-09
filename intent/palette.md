# Moe attribute palette
format: 1
subject: apps/web/src/components/palette/moeAttributes.ts
subject: apps/web/src/components/palette/MoePalette.tsx
subject: apps/web/src/components/palette/MoePalette.test.tsx
subject: apps/web/src/components/palette/moeAttributes.test.ts
subject: apps/web/src/components/palette/MoePaletteLocale.test.tsx
subject: apps/web/src/components/GeneratePanel.tsx
subject: apps/web/src/components/generate/CharacterSlot.tsx
subject: apps/web/src/components/generate/CharacterSlotsRow.tsx
subject: apps/web/src/components/generate/StyleNegativeSection.tsx
subject: apps/web/src/components/generate/useCharacterCast.ts
subject: apps/web/src/components/generate/TagsDrawer.tsx
subject: apps/web/src/components/GeneratePanel.test.tsx
subject: apps/web/src/components/character/CharacterDrawer.tsx
subject: apps/web/src/components/character/CharacterDrawer.test.tsx

## Commitments

- The palette offers three groups and eight categories with sections instead of eight flat tabs.
  This is a coordinator call, not an owner decision.
  Grouping the expanded choices keeps related attributes together while preserving the planned section order.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette component > shows only the active group's categories and switches to that group's first tab`
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette unit logic > declares the three groups and eight ordered categories with ordered sections`

- The owner answered the coordinator's recommendation to add an Expression tab, a small Personality tab and rename Eyes & Expression to Eyes with 「做完就佈署」. The Personality tab and the Eyes rename stand; the Expression tab was later removed by the owner's ownership decision below.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette component > shows a category note only on its category`
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette component > shows only the active group's categories and switches to that group's first tab`

- The palette offers only fixed traits that show when the character is clothed; expressions, gestures and clothing are left to the sd-xl-prompt prompt pack. The owner asked 「是否去除服裝就好，還有表情算人設一部份對嗎」 and answered the resulting removal plan with 「y」 and 「同意」.
  One owner per tag keeps a choice from being offered, and maintained, in two places.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette unit logic > declares the three groups and eight ordered categories with ordered sections`

- The owner asked for more options across each tab and finer divisions for hair, eyes, personality, moe traits and outfits, saying 「attr能選的選項還是不夠多，每個tab太侷限了，髮型和眼睛也應該細分，尤其髮型應該有前後髮的分別，眼睛有眼型和顏色的分別，個性和萌要素可以展開，服裝也應該更加多元」. Clothing later moved to the prompt pack under the ownership decision above.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette unit logic > declares the three groups and eight ordered categories with ordered sections`
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette data guards > keeps the palette data structurally valid and free of age cues`

- The owner asked to add the recommended fixed traits: a Breast shape section, a Makeup section, gigantic breasts, hair down, up, flaps and hair ears, more animal ears, wings and a dragon tail, sharp teeth, a mole on the breast and hair ties, saying 「先補建議的」. Scars and tan lines, which needed a note, were left out.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette unit logic > declares the three groups and eight ordered categories with ordered sections`
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette unit logic > replaces each exclusive attribute in place`

- The owner handed over a list of fixed-trait additions and corrections, 「角色卡基本屬性：建議增補清單」, built on one rule: the character card holds the fixed traits that show while clothed and do not change across scenes (hair, eyes, fixed face details, breast size and shape, build, skin, species traits, accessories, piercings and tattoos), and the sd-xl-prompt prompt pack keeps the nude-only traits, the per-image states (expression, gaze, pose, fluids, blush, sweat, messy hair) and the clothing. Its tag evidence is an offline Danbooru snapshot (2025-09). The palette took its additions: split-color hair; two side up and one side up in a new Side up section; more buns, braids, front-hair and texture options; two-tone eyes, cross and x pupils, white eyelashes and eye makeup; eye bags, face marks, scars, more moles and lips; nail colours; a new Species section; more horns, ears, tails and wings; abs and a thigh gap; more skin colours and tanlines; gyaru and chuunibyou; more hair accessories and eyewear frames; and a new Jewelry section. The scars and tan lines that the earlier answer left out are now in, each with a note (a scar is a fixed design mark, not a fresh wound; tan lines show only where the skin is exposed).
  The additions and corrections are the owner's; the next item records where each tag was placed, which is not.
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette fixed-trait additions > offers each added tag once, in the section the list names or the one the coordinator chose`
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette fixed-trait additions > gives every tag a label in every catalog, different in Traditional Chinese, and every label key belongs to a tag`

- Each added tag is in the section the handover names where it names one (the hair, eye, face-detail, makeup, species, skin and personality sections, and body proportions for abs and a thigh gap). For the rest the handover names none, and the coordinator placed them: horns and long pointy ears in Ears and horns, and extra tails and wings in Tails, wings and halo, where their relatives are; the eyewear frames in the eyewear section, which already holds glasses; earrings, bracelet, ring, anklet and wedding ring in the new Jewelry section, whose title the handover proposes; tanlines in Skin.
  This is a coordinator call, not an owner decision.
  Putting each tag with the options it belongs to, and in a new section only where none fits, keeps the section list short and the tab navigable.
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette fixed-trait additions > offers each added tag once, in the section the list names or the one the coordinator chose`
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette fixed-trait additions > places the new sections in the existing order`

- The handover's corrections took out very long braid (it is not a Danbooru tag; Braid with Very long hair replaces it, which the Braids and buns section's note says), empty eyes, constricted pupils, narrowed eyes (states that change in every picture, owned by the prompt pack's expression module), messy hair (the prompt pack already owns aftermath.messy_hair), collar (the prompt pack lists collars and leashes as excluded) and surgical mask (a costume prop, not a fixed trait). Choker and Ribbon choker stay. Dandere and Kuudere stay with a note that their effect is weak, and Pixie cut, Pointy breasts and Broad shoulders stay with a note that their effect is unverified; Pixie cut is labelled 俏麗短髮 so that a search for 精靈 finds only the elf. Asked about hat, beret and witch hat, which the handover left to the owner, the owner answered 「全部移出」, so all three are out: hats are clothing, which the prompt pack owns.
  One owner per tag keeps a choice from being offered, and maintained, in two places.
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette fixed-trait additions > no longer offers the removed tags or the tags the owner ruled out`
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette fixed-trait additions > shows each note's exact text in both catalogs, naming the chips as they are shown`
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette fixed-trait additions > keeps elf and pixie cut apart in a Traditional Chinese search, and lets only horse tail share 馬尾 with the ponytail hairstyles`

- The age-cue guard (below) forbids petite and flat chest, which the handover recommended. Asked how to handle them, the owner answered 「保留保護，兩個都不加 (Recommended)」, so neither is added and the guard and its word lists are unchanged. Asked about the handover's kogal, a high-school gyaru, the owner answered 「不加，只加 gyaru (Recommended)」, so kogal is left out by that answer; the guard does not name it, and the test of tags the palette must not offer holds it. The palette also never offers mesugaki, himedere, bokukko, genki, menhera or ojou-sama, which are excluded or not live tags, and no succubus, which is an alias of demon girl. The species labels are the usual Taiwan terms (貓娘 for cat girl and so on) and none of them meets the guard's Chinese list.
  A tag that would need the guard's lists changed is left out and reported, never let through.
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette fixed-trait additions > no longer offers the removed tags or the tags the owner ruled out`
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette data guards > keeps the palette data structurally valid and free of age cues`

- Silver, light blue, dark blue, light purple, platinum blonde and light brown hair are options labelled “(legacy)” / 「（舊版）」 in the hair colour group, after the twelve current colours with silver and light blue first, and the section's note says they are old tags since merged into grey, blue, purple, blonde and brown hair, which models mostly learned before the merge. They replace each other and the current colours like any other hair colour, and that reaches cards already saved: a card whose tags hold silver hair or light blue hair now shows it as a chip, and choosing another colour replaces it in place. Its stored text is not touched until the card is edited. Blue skin and grey skin join Pale, Tan, Dark, dark-skinned female and very dark skin in the skin group, and colored skin does not replace them, so a colour can sit beside it. The skin section's note tells dark-skinned female (Danbooru's main tag for a woman's dark skin) from dark (the general one): prefer the first for a woman, the second otherwise, never both, and the Chinese label reads 深膚色（女性）. Two side up and one side up replace each other.
  This is a coordinator call, not an owner decision.
  The legacy tags are still understood by models that learned them before they were retired, so offering them, labelled, is low risk. The exclusive group keeps a card from holding two hair colours, and a typed legacy colour is a hair colour of that group, so a card that holds one behaves like a card that holds a current one rather than keeping two colours by accident. Colored skin names no colour, so it has to be able to sit beside one. The two side-up tags describe one tie each and cannot both hold. Dark and dark-skinned female are in one group because the handover asked for it, and the note says how to choose.
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette fixed-trait additions > keeps the exclusive groups of side up, skin and the legacy hair colours`
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette fixed-trait additions > lists the legacy hair colours last in the hair colour group, silver and light blue first, each labelled legacy`
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette unit logic > replaces each exclusive attribute in place`
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > keeps a saved card's tags that the palette no longer offers through load, edit and save, in the tags field where they can be removed`

- The Species section follows Tails, wings and halo in the traits tab, and the Jewelry section comes last after Neck; Side up follows Ponytails. Species is not first so that the traits tab keeps opening Ears and horns, its first section, by default, as before. The Jewelry section takes Earrings from the neck section, which is now titled Neck, so that ears, hands and feet are in one place; the headwear section, which keeps its id, is titled Eyewear and headphones now that its hats are gone and it holds twelve options, so it is kept, not folded into another.
  This is a coordinator call, not an owner decision.
  Section order follows how a person describes a character, from head to body, and a section's title says what it holds.
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette fixed-trait additions > places the new sections in the existing order`

- Wedding ring is offered in the Jewelry section, and the section's note says it suggests a married story in every picture and should be used only if the character is married by design. Notes about single tags (the legacy colours, dandere and kuudere, pixie cut, pointy breasts, broad shoulders, the braid, scars, colored skin, tan lines, dark skin and the wedding ring) use the section note, shown inside the section above its chips, so no new control or per-chip text crowds the chips on a phone and the note is readable by touch, where a tooltip is not. A note names a chip exactly as the chip is shown, in each language.
  This is a coordinator call, not an owner decision.
  The handover allowed the ring only with a note, and a ring worn in every scene is a fixed accessory the card can reasonably hold; the note keeps its story from arriving unannounced. A section note is the palette's existing way to say this, and a note on a tag is only as visible as the section it is in.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette section notes > shows each correction and caution note inside its section, beside its tags`
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette section notes > shows no note on a section that needs none`
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette fixed-trait additions > shows each note's exact text in both catalogs, naming the chips as they are shown`
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette fixed-trait additions > names in each note, in both languages, the chips that the note is about, as those chips are shown`
  - vitest: `apps/web/src/components/palette/MoePaletteLocale.test.tsx > palette notes and new sections in Traditional Chinese > shows the caution notes and the new section titles in Traditional Chinese, without English words`

- The new Traditional Chinese labels use the words Taiwanese readers know: 白金髮（舊版）, 西瓜皮, 耳針, 一字夾, 馬尾巴 (a search for 馬尾 also finds it, which is harmless because each result names its section), 老鼠尾巴, X 形瞳孔, 雙側半紮髮 and 單側半紮髮 in the 側邊半紮 section, 頭髮塞耳後, 瀏海往後夾, 環形髮髻, 腰間翅膀, 多條尾巴, 鈴鐺髮飾, 大圈耳環, 唇上痣, 筒狀髮飾, 鬼娘, 奇幻膚色 and 俏麗短髮 for pixie cut; the legacy hair colours end in the full-width 「（舊版）」 like the other catalog notes, and no label has a Latin word, only the single letter X in X 形瞳孔. No two tags of the palette share a Traditional Chinese label, so a search finds each by its own word.
  This is a coordinator call, not an owner decision.
  A label left in English would read as untranslated beside the tag shown next to it, and two tags with one label cannot be told apart in a list or a search.
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette fixed-trait additions > gives every tag a label in every catalog, different in Traditional Chinese, and every label key belongs to a tag`
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette fixed-trait additions > keeps elf and pixie cut apart in a Traditional Chinese search, and lets only horse tail share 馬尾 with the ponytail hairstyles`
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette section notes > opens the new sections with their tags and writes the tag, never a label`

- The owner asked whether height and body build should also be selectable, saying 「還有身高身材是否也應該為可選」.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette unit logic > declares the three groups and eight ordered categories with ordered sections`
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette data guards > keeps the palette data structurally valid and free of age cues`

- The owner said that twintails sometimes come out long and sometimes short and should be separate hairstyles, saying 「選了雙馬尾卻有時長有時短，應該分開成不同髮型」.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette unit logic > replaces each exclusive attribute in place`

- The owner said hair length and hairstyle should be separate tabs, saying 「所以應該是頭髮長度與髮型tab拆開」.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette unit logic > declares the three groups and eight ordered categories with ordered sections`

- The Personality guidance stays at category level.
  This is a coordinator call, not an owner decision.
  The note applies to the whole category.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette component > shows a category note only on its category`

- The standalone palette starts collapsed, exposes accessible toggle state and a live announcement, and shows an active count when palette tags are selected.
  This is a coordinator call, not an owner decision.
  The collapsed default preserves form space while the toggle and count keep the palette's state available.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette component > toggles the palette panel with its accessible controls and active count`

- The group switch shows tabs only for the selected group and selects that group's first category when the group changes.
  This is a coordinator call, not an owner decision.
  Limiting the visible tabs to one group keeps the expanded category list navigable.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette component > shows only the active group's categories and switches to that group's first tab`

- Category sections collapse independently; initially the first and active sections are open, section choices persist while the palette remains mounted, a section stays open after one of its tags is clicked even when that click removes its last active tag, and each tab can expand or collapse all its sections.
  This is a coordinator call, not an owner decision.
  Defaults surface the first choices and current selections without preventing users from keeping their own section state, and a section must not close under the pointer that just used it.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette component > opens the first and active sections, displays counts, remembers toggles, and expands or collapses all`
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette component > keeps a section open after clicking away its last active tag`

- The filter matches tag names and labels in the active language across every group, displays category and section headings, and restores the previous group, tab and section state when cleared.
  This is a coordinator call, not an owner decision.
  Searching all categories avoids requiring users to know which group contains a tag.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette component > filters across groups, shows an empty message, and restores the previous tab and section state`

- Active palette tags appear as removable chips in prompt order, each naming the tag as it is written in the prompt (short labels such as Blue or Cold would be ambiguous out of context); clearing a section or category removes only its tags and preserves all other prompt tokens.
  This is a coordinator call, not an owner decision.
  The chips expose active choices directly, while scoped clearing keeps typed and unrelated tags intact.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette component > lists selected chips in prompt order and removes a weighted tag when its chip is clicked`
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette component > clears a section or category while preserving unrelated prompt text`

- Exclusive groups replace their prior tag in place for twintails, ponytails, side up, eye tilt, hair and eye colours (hair colour includes the legacy colours), hair length, bust, breast lift (perky or sagging) and skin (including the fantasy and darker skin colours, but not colored skin).
  This is a coordinator call, not an owner decision.
  These choices describe one selected value at a time while unrelated prompt tokens retain their order.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette unit logic > replaces each exclusive attribute in place`

- Eye colours can coexist while Heterochromia is active; without Heterochromia, choosing a second eye colour replaces the first.
  This is a coordinator call, not an owner decision.
  The section relaxation permits the paired eye colours only when the enabling tag is present in the prompt.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette unit logic > allows two eye colours only while Heterochromia is active`

- Palette tags match exact cleaned prompt tokens, including weighted and bracketed forms, and active counts include tags across all categories. The prompt splits into tokens only at commas outside brackets, so a group of several tags such as `(red hair, long hair:1.2)` is one token: a palette tag inside it is not shown as chosen, choosing that tag adds it after the group, and clearing never cuts into the group.
  This is a coordinator call, not an owner decision.
  Exact token matching protects longer tags such as cat tail from being mistaken for tail. Splitting inside brackets let a toggle remove half of a weighted group and leave an unclosed bracket in the prompt, the bracket rule the owner set for composition with 「去重機制沒有檢查括號」.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette unit logic > matches exact cleaned tokens so tail never matches cat tail`
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette unit logic > treats a bracketed group in the prompt as one tag and leaves it whole`
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette component > clears a section without cutting into a bracketed group that holds one of its tags`
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette component > toggles the palette panel with its accessible controls and active count`

- The palette's tag data, written by the maintainer from Danbooru tag names, is guarded for normalized uniqueness, valid labels and sections, valid exclusive groups and relaxation targets, lowercase and comma-free tags, a minimum of 180 tags, and forbidden age-cue words in tags and labels. Labels are checked in every offered language: non-empty and unique within a section, and free of the English age-cue words and of their Traditional Chinese forms; the test holds those cues as per-word hashes, not as text. Group, category and section names and the notes are checked for the same words in every language.
  This is a coordinator call, not an owner decision.
  These checks make accidental data drift and excluded age cues visible in the web suite, and a translated label is shown as prominently as the English one was.
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette data guards > keeps the palette data structurally valid and free of age cues`

- The palette's group, category and section titles, its notes and every option label come from the en and zh-Hant catalogs, and so do its controls: the toggle, the live count, the filter, the empty result, Expand all, Collapse all, Clear category, Clear section and the Selected heading. Each option's label key ends in its tag, so an option without a label in a catalog fails typecheck. In Traditional Chinese each option shows its translated label followed by the tag it writes in small text, as 「粉紅髮 pink hair」; in English the label is shown alone, as before. Choosing an option writes its tag, never its label, so the prompt it writes is byte-identical in both languages.
  The owner answered 「y」 to translating the palette's labels and built-in category titles with the original tag shown in small text beside them, to never translating user-given names, and to a tag value that never changes with the language.
  Built-in option names are interface text and should follow the language; showing the original tag helps the user learn prompt tags, and the value sent is not changed. An English label is a short form of its tag in the same language, so the tag beside it would only repeat it.
  - vitest: `apps/web/src/components/palette/MoePaletteLocale.test.tsx > palette in Traditional Chinese > translates groups, categories, sections, notes and option labels and shows each option's tag beside it`
  - vitest: `apps/web/src/components/palette/MoePaletteLocale.test.tsx > palette in Traditional Chinese > filters by the translated label or the tag and names the category and section in the results`
  - vitest: `apps/web/src/components/palette/MoePaletteLocale.test.tsx > palette in Traditional Chinese > gives every built-in option, section, category and group a Traditional Chinese name of its own`
  - vitest: `apps/web/src/components/palette/MoePaletteLocale.test.tsx > palette in Traditional Chinese > the live count and the toggle follow a language switch`
  - vitest: `apps/web/src/components/palette/MoePaletteLocale.test.tsx > palette in English > shows option labels alone, as before, with no tag beside them`
  - vitest: `apps/web/src/components/palette/MoePaletteLocale.test.tsx > prompt written by the palette > is byte-identical in English and Traditional Chinese`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > composes the same prompt from palette traits, tag groups and a pack entry in English and in Traditional Chinese`

- In Traditional Chinese the palette uses the words Taiwanese readers of anime illustration prompts know: 髮色, 髮長, 髮型, 瞳色, 眼型, 個性, 萌要素 and 身材 for the categories, and for options such as 雙馬尾, 齊瀏海, 呆毛, 異色瞳, 三白眼, 傲嬌 and 病嬌. Every built-in name has a Chinese form of its own with no Latin word in it.
  This is a coordinator call, not an owner decision.
  A label left in English, or copied from the English catalog, would read as untranslated beside the tag shown next to it.
  - vitest: `apps/web/src/components/palette/MoePaletteLocale.test.tsx > palette in Traditional Chinese > gives every built-in option, section, category and group a Traditional Chinese name of its own`

- A selected chip shows its tag and an x icon and is named “{tag}, remove” / 「{tag}，移除」; it was named “Remove {tag}” beside the visible text “{tag} ×”.
  This is a coordinator call, not an owner decision.
  On the translated screens an accessible name that differs from the visible text starts with the visible text, so a speech-input user can say what they see.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette component > lists selected chips in prompt order and removes a weighted tag when its chip is clicked`
  - vitest: `apps/web/src/components/palette/MoePaletteLocale.test.tsx > palette in Traditional Chinese > translates groups, categories, sections, notes and option labels and shows each option's tag beside it`

- The owner was offered the palette only in the character editor; the palette only in the character editor plus an unsaved temporary character in a Characters slot, saved into a card when wanted; or the palette in both the character editor and the Tags drawer, and answered 「走B」. The palette left the generate form and is offered in the character editor, where fixed traits are chosen on the character they belong to (intent/character-web.md records the editor and the unsaved character). This replaces the Apply to target that sent the palette's choices to the shared prompt or to one slot's extra tags.
  The palette holds only fixed traits that define who a character is, and one owner per tag keeps a choice from being offered in two places; choosing traits on the character they belong to also keeps them from landing in the shared prompt, where in Blend they apply to both characters.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > leaves the palette out of the Tags drawer, which holds only tag groups and prompt-pack modules`
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > shows the palette in the create and edit modals and writes its clicks to the card's tags field`

- The Tags drawer, titled Tag groups, holds no palette and no Attributes tab, and the tag toolbar has no Attributes button or active attribute count. The Apply to switch stays for Style tag groups and prompt-pack modules; its help line says that they go to the chosen target, that negative groups always apply to the whole image and that a character's traits are chosen in its character editor, and without a selected character the drawer says that groups go to the shared prompt and a character can take its own. A switch left on a slot that is no longer filled falls back to Shared prompt for good. The Prompt field and each slot's extra tags keep accepting typed tags.
  This is a coordinator call, not an owner decision.
  The Apply to switch stays because tag groups and prompt-pack modules can still describe one character or the whole picture; the Attributes button and count go because nothing in the form is counted by them once the palette has left it.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > leaves the palette out of the Tags drawer, which holds only tag groups and prompt-pack modules`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > tells in the Tags drawer where the chosen Apply to target sends groups and where a character's traits are chosen`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > tells in the Tags drawer, while no character is selected, that groups go to the shared prompt and a character can take them`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > names each slot's extra tags box and keeps accepting typed tags there and in Prompt`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > does not move the Tags target back to a slot by itself when a card refills it`

## Unobserved

- The tag names and counts of the handover's additions are taken from an offline Danbooru snapshot (2025-09) and were not checked against the live site or any checkpoint. How a checkpoint reads each new tag is unobserved, in particular that Dandere and Kuudere have a weak effect, that Pixie cut, Pointy breasts and Broad shoulders are unverified, and that the legacy hair colours work because models learned them before they were retired.
  This is a coordinator call, not an owner decision.
  The offline snapshot and jsdom tests show which tags exist and where they are offered, not what an image looks like.
  Direction: misses.
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette fixed-trait additions > shows each note's exact text in both catalogs, naming the chips as they are shown`

- A search for a tag shows its chip without the note of its section, because the notes belong to the section body; someone who finds Dandere or the wedding ring by search does not see its note until the section is opened.
  This is a coordinator call, not an owner decision.
  Showing a section's note under a search result would repeat sentences such as “pick two eye colours above” where there is no above.
  Direction: misses.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette section notes > shows a found tag's chip in the search results without its section's note`

- The tag set has not been checked against each checkpoint's behavior, including colour effects and body tags.
  This is a coordinator call, not an owner decision.
  The supplied tag list and jsdom tests do not establish how each checkpoint interprets these prompt terms.
  Direction: misses.
  - vitest: `apps/web/src/components/palette/moeAttributes.test.ts > MoePalette data guards > keeps the palette data structurally valid and free of age cues`

- A headless Chromium run on stubbed API answers (a script outside the repository, run on 2026-10-26) opened the palette at 1440 and 390 pixels wide, switched groups and tabs, chose twintail and ponytail styles, two eye colours with Heterochromia on, a mouth state and the cold expressions, filtered across groups, removed a selected chip and removed the last active tag of a section, and found no horizontal overflow and no console error. Real phones, other browsers and long sessions remain unobserved, and jsdom does not measure rendered widths.
  This is a coordinator call, not an owner decision.
  The browser run covers layout and input paths that DOM assertions do not measure.
  Direction: misses; repeat on a real phone.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette component > shows only the active group's categories and switches to that group's first tab`

- Nested step-switching syntax such as `[tag1:tag2:10]` and unbalanced internal parentheses were not tested against `cleanTagToken`.
  This is a coordinator call, not an owner decision.
  The current cleaner handles the documented wrappers and weights only.
  Direction: misses.
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette unit logic > cleans weighted and parenthesized tags`

## Rejected

- Extracting localized facial and clothing traits via IP-Adapter crops: CLIP-Vision embeds global image semantics, distorting scene composition and bleeding color across the entire image. Native Danbooru tags provide precise, zero-VRAM feature control.
