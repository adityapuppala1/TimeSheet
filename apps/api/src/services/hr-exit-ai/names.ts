/** Takes people's names out of a text before it goes to a model (programme phase 8 D25). PURE. A list cannot catch a nickname; the pages say so. */
const NAME = "[name]";
const WORD = /[\p{L}\p{M}][\p{L}\p{M}'’-]*/gu;
const key = (word: string) => word.normalize("NFKC").toLocaleLowerCase("en").replace(/['’]s$/u, "");
const isCapital = (word: string) => /^\p{Lu}/u.test(word) || !/^\p{Ll}/u.test(word);

/** Every word of a name, two letters at least. */
export const nameWords = (names: Iterable<string>): Set<string> => new Set([...names].flatMap((n) => (n.match(WORD) ?? []).map(key)).filter((w) => w.length > 1));

/** A name word goes when it is written like a name, or stands beside another one ("priya nair"). "will" stays, "Will" goes. */
export function removeNames(text: string, words: ReadonlySet<string>): string {
  const found = [...text.matchAll(WORD)].map((m) => ({ at: m.index, word: m[0], named: words.has(key(m[0])) }));
  const beside = (i: number, step: 1 | -1) => {
    const other = found[i + step];
    if (!other?.named) return false;
    const [first, second] = step === 1 ? [found[i], other] : [other, found[i]];
    return /^[ .]{1,2}$/.test(text.slice(first.at + first.word.length, second.at));
  };
  let out = "";
  let from = 0;
  found.forEach((f, i) => {
    if (!f.named || !(isCapital(f.word) || beside(i, 1) || beside(i, -1))) return;
    out += text.slice(from, f.at) + NAME;
    from = f.at + f.word.length;
  });
  return out + text.slice(from);
}
