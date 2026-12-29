/**
 * What a mistyped word was meant to be: "chiken" is chicken, "bature" is bhature, "panipuri" is pani puri. Taken as
 * it stands, the search would say that the city has no chiken.
 *
 * It only looks at the words that the menus use, and changes a word only if exactly one of them comes that close.
 * So "burger" stays a burger, and the answer stays "no burger here", not butter chicken.
 */
export function meant(word: string, menus: ReadonlySet<string>): string[] {
  if (menus.has(word)) return [word];
  const same = [...menus].filter((one) => sound(one) === sound(word));
  if (same.length === 1) return same;
  for (let at = 3; at <= word.length - 3; at++) {
    const two = [word.slice(0, at), word.slice(at)];
    if (two.every((part) => menus.has(part))) return two;
  }
  // One slip makes another word of a short one: "thai" and "thali", "cake" and "cafe".
  const allowed = word.length < 5 ? 0 : word.length < 8 ? 1 : 2;
  const near = [...menus]
    .map((one) => ({ one, slips: slipsBetween(word, one) }))
    .filter(({ slips }) => slips <= allowed)
    .sort((a, b) => a.slips - b.slips);
  return near[0] && near[0].slips !== near[1]?.slips ? [near[0].one] : [word];
}

/** Indian words have no fixed spelling in Latin letters: kathi and kati, dosa and dossa, vada and wada. */
function sound(word: string): string {
  return word.replace(/h/g, '').replace(/w/g, 'v').replace(/(.)\1+/g, '$1');
}

/** How many letters are wrong, missing, too many, or swapped with the one next to them. */
function slipsBetween(a: string, b: string): number {
  let beforeLast: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const wrong = a[i - 1] === b[j - 1] ? 0 : 1;
      const swapped = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1];
      const bySwap = swapped ? beforeLast[j - 2]! + 1 : Infinity;
      row[j] = Math.min(last[j]! + 1, row[j - 1]! + 1, last[j - 1]! + wrong, bySwap);
    }
    beforeLast = last;
    last = row;
  }
  return last[b.length]!;
}
