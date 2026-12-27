/**
 * Finds tools by the words typed in the library.
 *
 * Every typed word has to match somewhere, in any order: in the name, in the name in another
 * language, in a keyword, or in the place and the description. The last two only support a word that
 * matched one of the others, so "delete pages" finds "Delete" in "Pages" and "pages" alone does not
 * list everything that is there. A word matches by its start, and a word that carries on after a
 * whole word of the tool matches too, which covers suffixes ("sayfaları", "silme"). Only when no
 * tool matches like this are small typos and other forms of a word accepted.
 */

export interface Searchable {
  readonly name: string;
  /** The name in the languages the interface is not in. */
  readonly otherNames?: readonly string[] | undefined;
  readonly description?: string | undefined;
  readonly place: string;
  readonly keywords: readonly string[];
  /**
   * Running it removes something at once. Unless its whole name is typed, such a tool is no certain
   * answer and gives way to others.
   */
  readonly removes?: boolean | undefined;
}

/** A tool with its words folded once, so a key press only compares. */
export interface IndexedTool<T extends Searchable> {
  readonly tool: T;
  readonly name: readonly string[];
  readonly otherNames: readonly (readonly string[])[];
  readonly keywords: readonly string[];
  readonly support: readonly string[];
  /** The other names and the keywords as typed phrases. */
  readonly phrases: ReadonlySet<string>;
}

export interface SearchResult<T> {
  /** The best match first. */
  readonly tools: readonly T[];
  /** Whether the first tool may be offered for Enter. */
  readonly certain: boolean;
}

/** Lower case the Turkish way, without diacritics and with `ı` as `i`, so `KUCULT` finds "küçült". */
function wordsOf(text: string): readonly string[] {
  const folded = text.toLocaleLowerCase('tr').normalize('NFD').replace(/\p{M}/gu, '').replace(/ı/g, 'i');
  return folded.match(/[\p{L}\p{N}]+/gu) ?? [];
}

export function indexTools<T extends Searchable>(tools: readonly T[]): readonly IndexedTool<T>[] {
  return tools.map((tool) => {
    const otherNames = (tool.otherNames ?? []).map(wordsOf);
    const keywords = tool.keywords.map(wordsOf);
    return {
      tool,
      name: wordsOf(tool.name),
      otherNames,
      keywords: keywords.flat(),
      support: wordsOf(`${tool.place} ${tool.description ?? ''}`),
      phrases: new Set([...otherNames, ...keywords].map((words) => words.join(' '))),
    };
  });
}

/** Words that say next to nothing about a tool. */
const SMALL_WORDS = new Set(['a', 'an', 'the', 'to', 'of', 'as', 'in', 'my', 'this', 've', 'bir', 'bu']);

/** What every tool works on: "compress pdf" asks for "compress". */
const ANY_DOCUMENT = /^(pdf|files?|documents?|dosya(yi|lar|lari)?|belge(yi|ler|leri)?)$/;

/** Whether a tool may be found although this typed word matches nothing of it. */
const optional = (typed: string) => SMALL_WORDS.has(typed) || ANY_DOCUMENT.test(typed);

type Match = (typed: string, word: string) => boolean;

const starts: Match = (typed, word) => word.startsWith(typed);
/** Shorter words of a tool ("not", "ek") begin too many others. */
const carriesOn: Match = (typed, word) => word.length >= 3 && typed.startsWith(word);

/** Another form of the word ("rotating", "rotate"), or a slip of one letter, two in a long word. */
const resembles: Match = (typed, word) => {
  if (typed.length < 4 || word.length < 5 || typed[0] !== word[0]) return false;
  const shorter = Math.min(typed.length, word.length);
  let shared = 1;
  while (shared < shorter && typed[shared] === word[shared]) shared += 1;
  const longestRest = Math.max(typed.length, word.length) - shared;
  if (shared >= Math.max(4, Math.ceil(shorter * 0.7)) && longestRest <= 4) return true;
  return slips(typed, word) <= (typed.length < 8 ? 1 : 2);
};

/** Letters added, dropped, changed or swapped with the next between `a` and `b`. */
function slips(a: string, b: string): number {
  let beforeLast: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, column) => column);
  for (let row = 1; row <= a.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= b.length; column += 1) {
      const same = a[row - 1] === b[column - 1];
      let least = Math.min(
        (last[column] as number) + 1,
        (current[column - 1] as number) + 1,
        (last[column - 1] as number) + (same ? 0 : 1),
      );
      if (row > 1 && column > 1 && a[row - 1] === b[column - 2] && a[row - 2] === b[column - 1]) {
        least = Math.min(least, (beforeLast[column - 2] as number) + 1);
      }
      current.push(least);
    }
    beforeLast = last;
    last = current;
  }
  return last[b.length] as number;
}

/** What a typed word is worth where it matches the start of a word, and where it carries on after one. */
const NAME = [8, 6] as const;
const OTHER_NAME = [7, 5] as const;
const KEYWORD = [4, 3] as const;
const SUPPORT = [2, 1] as const;
const INSIDE_NAME = 5;
const FIRST_WORD = 1;
const WHOLE_NAME = 3;
/** For a whole keyword phrase, more with each of its words. */
const phraseWorth = (words: number) => 3 * words;
/** Taken from a tool that removes something while its whole name is not typed. */
const HELD_BACK = 6;

function worth(typed: string, words: readonly string[], [start, rest]: readonly [number, number]): number {
  if (words.some((word) => starts(typed, word))) return start;
  return words.some((word) => carriesOn(typed, word)) ? rest : 0;
}

/** `strong` is for a match in a name or a keyword; a tool needs at least one. */
interface WordScore {
  readonly score: number;
  readonly strong: boolean;
}

function scoreWord(typed: string, tool: IndexedTool<Searchable>, loose: boolean): WordScore {
  const first = tool.name[0] !== undefined && starts(typed, tool.name[0]) ? FIRST_WORD : 0;
  let strong = Math.max(
    worth(typed, tool.name, NAME) + first,
    typed.length >= 3 && tool.name.some((word) => word.includes(typed)) ? INSIDE_NAME : 0,
    ...tool.otherNames.map((name) => worth(typed, name, OTHER_NAME)),
    worth(typed, tool.keywords, KEYWORD),
  );
  if (loose && strong === 0) {
    const near = (words: readonly string[]) => words.some((word) => resembles(typed, word));
    strong = near(tool.name) ? 3 : tool.otherNames.some(near) || near(tool.keywords) ? 2 : 0;
  }
  const score = strong + worth(typed, tool.support, SUPPORT);
  return { score: SMALL_WORDS.has(typed) ? Math.min(score, 1) : score, strong: strong > 0 };
}

const wholeNameTyped = (typed: readonly string[], tool: IndexedTool<Searchable>) =>
  [tool.name, ...tool.otherNames].some(
    (name) => name.length > 0 && name.every((word) => typed.includes(word)),
  );

function scoreTool(typed: readonly string[], tool: IndexedTool<Searchable>, loose: boolean): number {
  let total = 0;
  let strong = false;
  for (const word of typed) {
    const found = scoreWord(word, tool, loose);
    if (found.score === 0 && !optional(word)) return 0;
    total += found.score;
    strong ||= found.strong;
  }
  if (!strong) return 0;
  if (wholeNameTyped(typed, tool)) total += WHOLE_NAME;
  if (tool.phrases.has(typed.join(' '))) total += phraseWorth(typed.length);
  return total;
}

export function searchTools<T extends Searchable>(
  index: readonly IndexedTool<T>[],
  query: string,
): SearchResult<T> {
  const typed = wordsOf(query);
  const ranked = (loose: boolean) =>
    index
      .map((entry) => ({ entry, score: scoreTool(typed, entry, loose) }))
      .filter(({ score }) => score > 0)
      .map(({ entry, score }) => {
        const held = entry.tool.removes === true && !wholeNameTyped(typed, entry);
        return { tool: entry.tool, held, score: held ? score - HELD_BACK : score };
      })
      .sort((a, b) => b.score - a.score);
  const exact = ranked(false);
  const found = exact.length > 0 ? exact : ranked(true);
  return { tools: found.map(({ tool }) => tool), certain: found[0]?.held === false };
}
