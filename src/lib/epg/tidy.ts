// Guide titles tidied for TV Tender Player (xmltv.php?…&tidy=1). Many providers' guides pack extra
// details into the title, which other players show as they are, so the guide they get is unchanged:
//   "The Thundermans - A Midsummer Night's Scheme"  → title + episode line
//   "SportsCenter ᴸᶦᵛᵉ", "LaLiga al día ᴺᵉʷ"          → a Live / New mark instead of the small letters
//   "Live: Women's College Volleyball"               → a Live mark instead of the prefix
import { LIVE, PREMIERE } from "./xmltv";

// Small (superscript and modifier) letters, as providers write ᴸᶦᵛᵉ, ᴺᵉʷ, ᴿᴬᵂ.
const SMALL = "ᴬ-ᵪᵸᶛ-ᶿʰ-ʸˠ-ˤ⁰-ₜᵃ-ᵛⁱⁿ";
const SMALL_TAIL = new RegExp(`\\s*([${SMALL}]{2,})\\s*$`);

// Superscript letter → plain letter, for reading the mark.
const PLAIN: Record<string, string> = {
  ᴬ: "a", ᴮ: "b", ᴰ: "d", ᴱ: "e", ᴳ: "g", ᴴ: "h", ᴵ: "i", ᴶ: "j", ᴷ: "k", ᴸ: "l", ᴹ: "m", ᴺ: "n", ᴼ: "o", ᴾ: "p", ᴿ: "r", ᵀ: "t", ᵁ: "u", ⱽ: "v", ᵂ: "w",
  ᵃ: "a", ᵇ: "b", ᶜ: "c", ᵈ: "d", ᵉ: "e", ᶠ: "f", ᵍ: "g", ʰ: "h", ⁱ: "i", ᶦ: "i", ʲ: "j", ᵏ: "k", ˡ: "l", ᵐ: "m", ⁿ: "n", ᵒ: "o", ᵖ: "p", ʳ: "r", ˢ: "s", ᵗ: "t", ᵘ: "u", ᵛ: "v", ʷ: "w", ˣ: "x", ʸ: "y", ᶻ: "z",
};
const MARKS: Record<string, number> = { live: LIVE, new: PREMIERE };

/** " - " once, with real words either side: "Show - Episode". Not "Spider-Man", not "A - B - C". */
const SHOW_EPISODE = /^(.{3,}?\S) - (\S.{1,})$/;

export function tidyProgramme(p: { title: string; subTitle: string | null; flags: number }): { title: string; subTitle: string | null; flags: number } {
  let { title, subTitle, flags } = p;
  // A mark in small letters at the end: a Live / New flag when we know it, otherwise left alone.
  const tail = SMALL_TAIL.exec(title);
  if (tail) {
    const word = [...tail[1]].map((c) => PLAIN[c] ?? "?").join("");
    if (MARKS[word] !== undefined) {
      flags |= MARKS[word];
      title = title.slice(0, tail.index).trimEnd();
    }
  }
  // "Live: …" → Live.
  const live = /^live\s*:\s*(.+)$/i.exec(title);
  if (live) {
    flags |= LIVE;
    title = live[1];
  }
  // "Show - Episode" when the guide gave no episode line of its own.
  // Not a match with a one-word label in front ("Fussball: AC Milan - Sunderland AFC"): that dash is "versus".
  if (!subTitle && title.split(" - ").length === 2 && !/^[^\s:]+:\s/.test(title)) {
    const m = SHOW_EPISODE.exec(title);
    if (m) {
      title = m[1];
      subTitle = m[2];
    }
  }
  return { title, subTitle, flags };
}
