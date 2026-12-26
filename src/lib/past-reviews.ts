import { decodeEntities } from "./prtimes";

/**
 * サイト（conveniice.com）に載っている過去のレビュー記事から、同じ商品・同じシリーズのものを探す。
 * 「前回はいくらで、どんな作りだったか」を新作記事に書くための材料。
 *
 * 公開されている検索とページだけを読む（トークンは送らない）。
 * 失敗しても記事づくりは止めない（空の配列を返す）。
 */
export interface PastReview {
  /** 例: まるで甘熟いちご 2023 */
  title: string;
  /** 例: /archives/57749.html */
  path: string;
  /** 掲載年月（例: 2023年1月）。読めなければ空 */
  posted: string;
  /** 商品情報の表（価格・種別・内容量・エネルギー）と本文の冒頭 */
  text: string;
}

const SITE_URL = (process.env.EMDASH_SITE_URL || "https://www.conveniice.com").replace(/\/+$/, "");
const MAX_REVIEWS = 3;

/** 商品名の比較用。ブランド名・年・記号を落とす */
function core(name: string): string {
  return name
    .normalize("NFKC")
    .replace(/セブンプレミアム(ゴールド)?|セブン[-‐ー]?イレブン|ファミマル|ウチカフェ|Uchi Caf[eé]/gi, "")
    .replace(/20\d\d年?/g, "")
    .replace(/[\s『』「」（）()＆&・/／!！?？〜~\-‐]/g, "")
    .toLowerCase();
}

/** 2文字ずつの重なり具合（0〜1） */
export function nameSimilarity(a: string, b: string): number {
  const grams = (s: string) => {
    const c = core(s);
    return new Set(Array.from({ length: Math.max(0, c.length - 1) }, (_, i) => c.slice(i, i + 2)));
  };
  const x = grams(a);
  const y = grams(b);
  if (x.size === 0 || y.size === 0) return 0;
  let hit = 0;
  x.forEach((g) => y.has(g) && hit++);
  return (2 * hit) / (x.size + y.size);
}

const strip = (html: string) =>
  decodeEntities(html.replace(/<(script|style|svg)[\s\S]*?<\/\1>/gi, "").replace(/<\/(p|h\d|li|div|dd)>/gi, "\n").replace(/<[^>]+>/g, ""))
    .replace(/[ \t　]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();

/** レビュー記事のHTML → 商品情報の表と本文 */
export function parseReviewPage(html: string): { posted: string; text: string } {
  const article = html.match(/<article[\s\S]*?<\/article>/i)?.[0] || "";
  const when = article.match(/<time[^>]*datetime=["'](\d{4})-(\d{2})/i) || article.match(/<time[^>]*>[^<\d]*(\d{4})[./](\d{1,2})/i);
  const posted = when ? `${when[1]}年${Number(when[2])}月` : "";
  const facts = [...article.matchAll(/<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/gi)]
    .map((m) => [strip(m[1]), strip(m[2]).replace(/\n/g, " ")])
    // 発売日は年の入力違いがあるので使わない。いつの記事かは掲載年月で示す
    .filter(([k]) => /価格|種別|内容量|エネルギー/.test(k))
    .map(([k, v]) => `${k}：${v}`);
  const paras = [...article.matchAll(/<(p|h2|h3)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi)]
    .map((m) => strip(m[2]).replace(/\n/g, " "))
    .filter((t) => t && !/^(こん(にち|ばん)は|おはよう|アイスマン福留でした)/.test(t));
  return { posted, text: [...facts, ...paras].join("\n").slice(0, 2200) };
}

async function get(url: string): Promise<Response | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(6000), cache: "no-store" });
    return res.ok ? res : null;
  } catch {
    return null;
  }
}

export async function findPastReviews(productName: string): Promise<PastReview[]> {
  const q = core(productName);
  if (q.length < 3) return [];
  try {
    const res = await get(`${SITE_URL}/_emdash/api/search?collections=posts&limit=12&q=${encodeURIComponent(q)}`);
    const items: { slug?: string; title?: string }[] = (await res?.json())?.data?.items || [];
    const near = items
      .filter((i) => i.slug && i.title)
      .map((i) => ({ slug: i.slug!, title: i.title!, sim: nameSimilarity(productName, i.title!) }))
      .filter((i) => i.sim >= 0.4)
      .sort((a, b) => b.sim - a.sim)
      .slice(0, MAX_REVIEWS);
    const pages = await Promise.all(
      near.map(async ({ slug, title }) => {
        const path = `/archives/${encodeURIComponent(slug)}.html`;
        const page = await get(`${SITE_URL}${path}`);
        if (!page) return null;
        const { posted, text } = parseReviewPage(await page.text());
        return text ? { title, path, posted, text } : null;
      })
    );
    return pages.filter((p): p is PastReview => p !== null);
  } catch (e) {
    console.error("[past-reviews]", e);
    return [];
  }
}
