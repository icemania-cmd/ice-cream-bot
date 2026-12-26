import Anthropic from "@anthropic-ai/sdk";
import { CLAUDE_MODEL } from "./config";
import type { QueuedItem } from "./store";

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY! });

/**
 * conveniice.com の「新作アイス情報」（1商品1記事）に載せる内容。
 * 承認画面で人が確認・修正してから送る。
 *
 * 配信元（PR TIMES / @Press）の文面をそのまま載せない。サイトの書式に合わせて
 * 書き直した紹介文にする。配信元の名前も本文に出さない。
 */
export interface SiteDraft {
  maker: string;
  productName: string;
  /** YYYY-MM-DD。不明なら空 */
  releaseDate: string;
  /** 表示用の発売日（例：12月8日／12月上旬／順次）。空なら releaseDate から作る */
  releaseDateText: string;
  kind: "新商品" | "期間限定" | "再販・復刻" | "リニューアル" | "その他";
  /** 税込価格の数字だけ（例：216）。不明なら空 */
  priceTax: string;
  /** 価格の補足（オープン価格／店舗により異なる／税抜◯円 など） */
  priceNote: string;
  /** 内容量（例：110ml／70ml×2本） */
  capacity: string;
  iceType: "アイスクリーム" | "アイスミルク" | "ラクトアイス" | "氷菓" | "その他" | "不明";
  salesArea: string;
  salesChannel: string;
  /** 紹介文（300〜500字、段落は空行で区切る） */
  body: string;
}

export const SITE_KINDS = ["新商品", "期間限定", "再販・復刻", "リニューアル", "その他"] as const;
export const SITE_ICE_TYPES = ["アイスクリーム", "アイスミルク", "ラクトアイス", "氷菓", "その他", "不明"] as const;

const DRAFT_TOOL: Anthropic.Tool = {
  name: "site_article",
  description: "新作アイス情報ページに載せる商品記事",
  input_schema: {
    type: "object",
    properties: {
      maker: { type: "string", description: "メーカー名（株式会社などの法人格は外す。例：ロッテ／森永乳業／ハーゲンダッツ）" },
      product_name: { type: "string", description: "商品名（シリーズ名を含む正式名。例：クーリッシュ もぎたて巨峰）" },
      release_date: { type: "string", description: "発売日 YYYY-MM-DD。日が特定できなければ空" },
      release_date_text: { type: "string", description: "発売日の表記。例：12月8日／12月上旬／12月中旬より順次。日付が特定できるときは空でよい" },
      kind: { type: "string", enum: [...SITE_KINDS] },
      price_tax: { type: "string", description: "税込価格の数字だけ。例：216。税込が書かれていなければ空" },
      price_note: { type: "string", description: "価格の補足。税込が無く税抜だけなら「税抜◯円」、オープン価格ならその旨。無ければ空" },
      capacity: { type: "string", description: "内容量。例：110ml／70ml×2本／1個。無ければ空" },
      ice_type: { type: "string", enum: [...SITE_ICE_TYPES], description: "種類別。原文に書いていなければ「不明」" },
      sales_area: { type: "string", description: "販売エリア。例：全国／関東・甲信越。無ければ空" },
      sales_channel: { type: "string", description: "販売店。例：セブン-イレブン限定／全国のコンビニ・スーパー／ファミリーマート先行。無ければ空" },
      body: { type: "string", description: "紹介文" },
    },
    required: ["maker", "product_name", "release_date", "release_date_text", "kind", "price_tax", "price_note", "capacity", "ice_type", "sales_area", "sales_channel", "body"],
  },
};

function buildPrompt(item: QueuedItem): string {
  return `あなたはアイス専門サイト「アイスクリームマニア」の編集者です。
次の発売情報（原文）をもとに、サイトの「新作アイス情報」に載せる商品記事を作ってください。

【絶対に守ること】
- 原文に書かれている事実だけを使う。書かれていないことは書かない（価格・日付・内容量・販売店は特に）。不明な項目は空にする
- 原文の文をそのまま写さない。サイトの読者向けに、自分の言葉で書き直す
- 「プレスリリース」「PR TIMES」「@Press」「発表によると」など、情報の出どころを示す言葉は使わない
- メーカーの宣伝文句（「史上最高の」「贅沢な」など）は、原文で商品の特徴として説明されている範囲で、落ち着いた言い方に直す
- 絵文字・顔文字・感嘆符の連打は使わない。URLは入れない
- 発売日に年が書かれていなければ、配信日（${jstDate(item.publishedAt)}）にいちばん近い年にする

【紹介文（body）の書き方】
- 300〜500字。です・ます調。3〜4段落に分け、段落は空行で区切る
- 1段落目：どのメーカーの何が、いつから、どこで買えるか（結論）
- 2段落目：味・食感・素材・形状など、商品の中身の特徴
- 3段落目：パッケージや背景（シリーズの位置づけ、季節、きっかけ）。原文に無ければ省く
- 最後に1文：価格と内容量（例：価格は216円（税込）、内容量は110ml。）。不明なら省く
- 商品名はカッコ『』で囲む。メーカー名は本文の最初に1回だけ

【タイトル】
${item.title}

【原文】
${item.sourceExcerpt || "（原文なし。タイトルだけで分かる範囲で書き、分からない項目は空にする）"}

site_article ツールで結果を返してください。`;
}

/** ISO日時 → 日本時間の YYYY-MM-DD。読めなければ今日 */
function jstDate(iso: string): string {
  const t = Date.parse(iso);
  return new Date((Number.isNaN(t) ? Date.now() : t) + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/**
 * 発売日の「年」を決め直す。発表文は「12月29日（火）」のように年を書かないことが多く、
 * Claude が前の年を入れることがあった（2026-12-26）。年はモデルに任せず、次の順で決める。
 *  1) 原文に「2026年12月29日」のように年つきで書かれていれば、その年
 *  2) 曜日が書かれていれば、曜日が合う年のうち配信日にいちばん近い年
 *  3) どちらも無ければ、配信日にいちばん近い年
 * 原文に月日そのものが無いときは触らない（checkSiteDraft が警告を出す）。
 */
export function fixReleaseYear(date: string, sourceText: string, publishedAt: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return date;
  const src = norm(sourceText || "");
  const md = `0?${Number(m[2])}月0?${Number(m[3])}日`;
  const withYear = [...src.matchAll(new RegExp(`(\\d{4})年${md}`, "g"))].map((x) => x[1]);
  if (withYear.length > 0) return withYear.includes(m[1]) ? date : `${withYear[0]}-${m[2]}-${m[3]}`;
  const hit = new RegExp(`(?<!\\d)${md}(?:[（(]([日月火水木金土]))?`).exec(src);
  if (!hit) return date;

  const base = Date.parse(`${jstDate(publishedAt)}T00:00:00Z`);
  const baseYear = new Date(base).getUTCFullYear();
  const all = [baseYear - 1, baseYear, baseYear + 1]
    .map((y) => `${y}-${m[2]}-${m[3]}`)
    .map((d) => ({ d, t: Date.parse(`${d}T00:00:00Z`) }))
    .filter((c) => !Number.isNaN(c.t));
  const sameDay = hit[1] ? all.filter((c) => "日月火水木金土"[new Date(c.t).getUTCDay()] === hit[1]) : [];
  const pool = sameDay.length > 0 ? sameDay : all;
  if (pool.length === 0) return date;
  return pool.reduce((a, b) => (Math.abs(b.t - base) < Math.abs(a.t - base) ? b : a)).d;
}

/** 種類別が原文に書かれているか。「アイスクリーム」は一般名としても出るので「種類別」の記載も要る */
function iceTypeInSource(iceType: string, sourceText: string): boolean {
  const src = norm(sourceText);
  return src.includes(iceType) && (iceType !== "アイスクリーム" || src.includes("種類別"));
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const pick = <T extends readonly string[]>(v: unknown, list: T, fallback: T[number]): T[number] =>
  (list as readonly string[]).includes(str(v)) ? (str(v) as T[number]) : fallback;

export async function generateSiteDraft(item: QueuedItem): Promise<SiteDraft> {
  const message = await anthropic.messages.create({
    model: CLAUDE_MODEL,
    max_tokens: 1500,
    tools: [DRAFT_TOOL],
    tool_choice: { type: "tool", name: "site_article" },
    messages: [{ role: "user", content: buildPrompt(item) }],
  });
  const toolUse = message.content.find((c): c is Anthropic.ToolUseBlock => c.type === "tool_use");
  if (!toolUse) throw new Error("Claude が site_article ツールを返しませんでした");
  const raw = toolUse.input as Record<string, unknown>;
  const date = str(raw.release_date);
  const releaseDate = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : /^\d{4}-\d{2}-\d{2}$/.test(item.releaseDate || "") ? item.releaseDate : "";
  const iceType = pick(raw.ice_type, SITE_ICE_TYPES, "不明");
  return {
    maker: str(raw.maker) || item.maker || "",
    productName: str(raw.product_name) || item.productName || "",
    releaseDate: fixReleaseYear(releaseDate, item.sourceExcerpt || "", item.publishedAt),
    releaseDateText: str(raw.release_date_text),
    kind: pick(raw.kind, SITE_KINDS, "新商品"),
    priceTax: str(raw.price_tax).replace(/[^\d]/g, ""),
    priceNote: str(raw.price_note),
    capacity: str(raw.capacity),
    iceType: iceTypeInSource(iceType, item.sourceExcerpt || "") ? iceType : "不明",
    salesArea: str(raw.sales_area),
    salesChannel: str(raw.sales_channel),
    body: str(raw.body),
  };
}

/** 全角数字→半角、空白除去。原文との突き合わせ用 */
function norm(s: string): string {
  return s
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\s　,，]/g, "");
}

/**
 * 原文に無い数字が記事に入っていないか。X投稿文と同じ考え方で、
 * 「原文で確認できない」項目を人に見せて判断してもらう。
 * 日付の「12月8日」は原文で「12月8日」「12/8」「2026年12月8日」のどれでもよいので、
 * 月・日の数字が原文に出ていればよしとする。
 */
export function checkSiteDraft(draft: SiteDraft, sourceText: string, publishedAt?: string): string[] {
  const src = norm(sourceText || "");
  if (!src) return ["原文が無いため、数字の突き合わせができていません"];
  const out: string[] = [];
  const has = (s: string) => s && src.includes(norm(s));

  if (draft.priceTax && !has(draft.priceTax)) out.push(`価格「${draft.priceTax}円」が原文に見当たりません`);
  // 「1」だけだと原文のどこかに必ずあるので、単位つき（1本・110ml）で突き合わせる
  const caps = norm(draft.capacity).match(/\d[\d.]*[^\d×xX*・／/（）()]*/g) || [];
  if (caps.some((c) => !src.toLowerCase().includes(c.toLowerCase()))) out.push(`内容量「${draft.capacity}」が原文に見当たりません`);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(draft.releaseDate);
  if (m) {
    const mo = String(Number(m[2]));
    const d = String(Number(m[3]));
    const ok = has(`${mo}月${d}日`) || has(`${mo}/${d}`) || has(`${m[2]}/${m[3]}`) || has(`${m[1]}-${m[2]}-${m[3]}`);
    if (!ok) out.push(`発売日「${mo}月${d}日」が原文に見当たりません`);
    // 月日が合っていても、年の取り違えは別に見る（配信日が無い古い項目は今日を基準にする）
    const right = fixReleaseYear(draft.releaseDate, sourceText, publishedAt || new Date().toISOString());
    if (right !== draft.releaseDate) out.push(`発売日の年「${m[1]}年」が違うかもしれません（${right.slice(0, 4)}年では？）`);
  }
  // 本文中の「◯円」「◯ml」「◯g」「◯kcal」は全部原文に無いとおかしい
  const nums = new Set<string>();
  for (const x of draft.body.matchAll(/(\d[\d,.]*)\s*(円|ml|mL|g|kcal|個|本|枚|種)/g)) nums.add(x[1].replace(/,/g, ""));
  for (const n of nums) if (!src.includes(norm(n))) out.push(`本文の数字「${n}」が原文に見当たりません`);
  return out;
}

/** 本文の長さ・禁止語の検査（投稿できない理由） */
export function blockingSiteDraft(draft: SiteDraft): string[] {
  const out: string[] = [];
  if (!draft.maker.trim()) out.push("サイト: メーカー名が空です");
  if (!draft.productName.trim()) out.push("サイト: 商品名が空です");
  const len = draft.body.replace(/\s/g, "").length;
  if (len < 120) out.push(`サイト: 本文が短すぎます（${len}字）`);
  if (len > 900) out.push(`サイト: 本文が長すぎます（${len}字）`);
  if (/https?:\/\//.test(draft.body)) out.push("サイト: 本文にURLが入っています");
  if (/PR\s?TIMES|@Press|プレスリリース|アットプレス/i.test(draft.body)) out.push("サイト: 情報の出どころを示す言葉が入っています");
  if (draft.releaseDate && !/^\d{4}-\d{2}-\d{2}$/.test(draft.releaseDate)) out.push("サイト: 発売日は 2026-12-24 の形で入れてください（不明なら空欄）");
  if (draft.priceTax && !/^\d+$/.test(draft.priceTax)) out.push("サイト: 価格は数字だけにしてください");
  return out;
}

/** 承認画面から来た値を SiteDraft に整える（型と長さだけ。中身の検査は上の2関数） */
export function parseSiteDraft(input: unknown): SiteDraft | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  const clip = (v: unknown, n: number) => str(v).replace(/\s+/g, " ").slice(0, n);
  return {
    maker: clip(o.maker, 60),
    productName: clip(o.productName, 120),
    releaseDate: clip(o.releaseDate, 10),
    releaseDateText: clip(o.releaseDateText, 30),
    kind: pick(o.kind, SITE_KINDS, "新商品"),
    priceTax: clip(o.priceTax, 8).replace(/[^\d]/g, ""),
    priceNote: clip(o.priceNote, 60),
    capacity: clip(o.capacity, 40),
    iceType: pick(o.iceType, SITE_ICE_TYPES, "不明"),
    salesArea: clip(o.salesArea, 60),
    salesChannel: clip(o.salesChannel, 80),
    body: str(o.body).replace(/\r\n?/g, "\n").slice(0, 2000),
  };
}
