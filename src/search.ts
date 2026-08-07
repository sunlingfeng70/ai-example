export interface SearchableBook {
  id: number;
  title: string;
  author: string;
  description: string;
  tags: string;
  state: "available" | "borrowed";
}

export interface SearchResult {
  id: number;
  title: string;
  author: string;
  state: "available" | "borrowed";
}

export interface Searcher {
  search(query: string, books: SearchableBook[]): SearchResult[];
}

function normalise(text: string): string {
  return text.toLowerCase();
}

function score(query: string, book: SearchableBook): number {
  const q = normalise(query);
  const title = normalise(book.title);
  const description = normalise(book.description);
  const tags = book.tags.split(",").map((t) => normalise(t.trim())).filter(Boolean);
  let score = 0;
  const seen = new Set<string>();
  for (const token of q.split(/[\s,，、。.!！?？/的]+/)) {
    if (!token || token.length < 2 || seen.has(token)) continue;
    if (title.includes(token)) score += 5;
    for (const tag of tags) {
      if (tag && (tag.includes(token) || token.includes(tag))) score += 3;
    }
    if (description.includes(token)) score += 2;
    seen.add(token);
  }
  return score;
}

export const keywordSearcher: Searcher = {
  search(query, books) {
    const q = query.trim();
    if (!q) return [];
    const ranked: { b: SearchableBook; score: number }[] = books
      .map((b) => ({ b, score: score(q, b) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);
    return ranked.map((x) => ({
      id: x.b.id,
      title: x.b.title,
      author: x.b.author,
      state: x.b.state,
    }));
  },
};

/**
 * Future embedding backend plugs in here (ADR-0001); until a model key is
 * configured we always use the keyword fallback.
 */
export async function makeSearcher(_apiKey?: string): Promise<Searcher> {
  return keywordSearcher;
}