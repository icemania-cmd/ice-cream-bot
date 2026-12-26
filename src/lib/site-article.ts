import Anthropic from "@anthropic-ai/sdk";
import { CLAUDE_MODEL } from "./config";
import type { QueuedItem } from "./store";
import { findPastReviews, type PastReview } from "./past-reviews";

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY! });

/**
 * サイトの記事だけは、判定やSNS文面（CLAUDE_MODEL）より文章力のあるモデルで書く。
 * 1日に数本しか作らないので費用は小さい。失敗したら CLAUDE_MODEL で書き直す。
 */
const SITE_ARTICLE_MODEL = process.env.SITE_ARTICLE_MODEL || "claude-opus-5-6";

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
  /**
   * 本文。段落は空行で区切る。使える記法は3つだけ:
   *   「## 見出し」「- 箇条書き」「[文字](/archives/12345.html)」（サイト内リンク）
   */
  body: string;
  /** 記事に使った過去のレビュー。数字とリンクの突き合わせに使う（サイトには送らない） */
  refs: PastReview[];
}

export const SITE_BODY_MIN = 120;
export const SITE_BODY_MAX = 2400;

export const SITE_KINDS = ["新商品", "期間限定", "再販・復刻", "リニューアル", "その他"] as const;
export const SITE_ICE_TYPES = ["アイスクリーム", "アイスミルク", "ラクトアイス", "氷菓", "その他", "不明"] as const;

const DRAFT_TOOL: Anthropic.Tool = {
  name: "site_article",
  description: "新作アイス情報ページに載せる商品記事",
  input_schema: {
    type: "object",
    properties: {
      maker: { type: "string", description: "メーカー名（株式会社などの法人格は外す。例：ロッテ／森永乳業／ハーゲンダッツ）。コンビニの自社商品は「セブン‐イレブン」「ファミリーマート」「ローソン」「ミニストップ」" },
      product_name: { type: "string", description: "商品名（シリーズ名を含む正式名。例：クーリッシュ もぎたて巨峰）" },
      release_date: { type: "string", description: "発売日 YYYY-MM-DD。日が特定できなければ空" },
      release_date_text: { type: "string", description: "発売日の表記。例：12月8日／12月上旬／12月中旬より順次。「順次」とあれば必ず入れる（例：12月8日から順次）。1日に決まっているときは空でよい" },
      kind: { type: "string", enum: [...SITE_KINDS] },
      price_tax: { type: "string", description: "税込価格の数字だけ。例：216。税込が書かれていなければ空" },
      price_note: { type: "string", description: "価格の補足。税抜価格が分かれば「税抜◯円」、オープン価格ならその旨。「税込」とだけ書かない。無ければ空" },
      capacity: { type: "string", description: "内容量。例：110ml／70ml×2本。原文に無ければ空（1本・1個と推測しない）" },
      ice_type: { type: "string", enum: [...SITE_ICE_TYPES], description: "種類別。原文に書いていなければ「不明」" },
      sales_area: { type: "string", description: "販売エリア。例：全国／関東・甲信越。無ければ空" },
      sales_channel: { type: "string", description: "販売店。例：セブン-イレブン限定／全国のコンビニ・スーパー／ファミリーマート先行。無ければ空" },
      body: { type: "string", description: "本文。指示した記法で書く" },
    },
    required: ["maker", "product_name", "release_date", "release_date_text", "kind", "price_tax", "price_note", "capacity", "ice_type", "sales_area", "sales_channel", "body"],
  },
};

export function buildPrompt(item: QueuedItem, refs: PastReview[]): string {
  const past = refs.length
    ? refs.map((r) => `■ ${r.title}（${r.posted || "時期不明"}掲載）\nリンク先: ${r.path}\n${r.text}`).join("\n\n")
    : "（見つかりませんでした）";
  return `アイス専門サイト「アイスクリームマニア」の「新作アイス 発売情報」に載せる記事を1本書いてください。
読者はアイスが好きで、商品名をすでに検索している人です。グルメ情報サイトのニュース記事のように、読めば商品のことがひととおり分かる記事にします。

材料は2つです。
- 【原文】今回の商品の発表文。今回の商品について書けるのは、ここに書かれた事実だけ
- 【過去記事】このサイトに載っている、名前の近い商品のレビュー。前の商品との違いを書くために使う

# 本文の組み立て
1. 書き出し（見出しなし、2〜3文）：どこから、何が、いつ出るか。続けて、この商品でいちばん伝えたい特徴を1つ。税込価格もここに入れる
2. 「## 見出し」をつけた節を2〜4つ。材料があるものだけを選ぶ
   - 商品の中身：製法、層や形、素材、味、食感、前の商品から変わった点。原文の説明を1つずつほどいて、何がどうなっているのかが伝わるように書く（必ず入れる）
   - これまでとの違い：【過去記事】と比べる。いつの商品が、いくらで、どんな作りだったか。同じ商品か同じシリーズだと言い切れるものがあるときは必ず入れ、[商品名](リンク先) の形で過去記事につなぐ。別の商品なら触れない
   - 発売の背景：企画、季節、コラボ相手、シリーズの説明、作り手の狙い
   - 一緒に出る商品：原文に同時発売や同じ企画の商品があれば、「- 商品名：価格。特徴を一言」の箇条書きにする
3. しめの言葉は書かない。発売日・価格・内容量などの一覧表は、本文の下にサイトが自動で付ける

# 長さ
700〜1,200字。ただし材料の量に合わせる。原文が短く過去記事も無いときは、見出し1つ・200〜300字で終える。言いかえ、商品名の解説、「〜な人におすすめ」のような呼びかけで字数を増やさない

# 事実の扱い
- 原文に無いことは書かない。価格、日付、内容量、カロリー、販売店、割合は特に。分からない項目は空にする
- 過去記事の数字は、いつの商品の数字かを同じ文に書く（例：2026年1月に紹介した前回は192円でした）。今回の数字として書かない
- 過去記事と今回の違いは、両方の材料に書かれていることだけで比べる。変わった理由や、値上げの評価は書かない。差額や増えた割合など、自分で計算した数字も書かない（両方の数字を並べれば伝わる）
- まだ食べていない商品なので、食べた感想を書かない。味や食感は「〜という」「〜をうたう」などを使い、メーカーの説明だと分かるように書く。過去のレビューの感想に触れるときは、前回の商品の話だと分かるように書く
- 発売日に年が書かれていなければ、配信日（${jstDate(item.publishedAt)}）にいちばん近い年にする
- 「プレスリリース」「PR TIMES」「@Press」「発表によると」など、情報の出どころを示す言葉は使わない

# 文章
- です・ます調。1文は60字くらいまで。1段落は2〜4文で、段落の間は空行
- 原文や過去記事の文を写さず、自分の言葉で書く
- 具体的な名詞と数字で書く。どの商品にも当てはまる言葉（上質な、贅沢な、心地よい、季節感あふれる、絶妙な、〜をお楽しみください、〜に仕上がっています、〜な一品）は使わない
- 見出しは12〜24字。中身が分かる言葉を入れ、読みたくなる言い方にする（長さと調子の例：湯上がりに似合う、まっ白なモナカ）。「商品の特徴」「まとめ」のような見出しにしない
- 商品名は最初に出すときだけ『』で囲む。絵文字、感嘆符、太字、外部のURLは使わない

【タイトル】
${item.title}

【今回の商品】
${item.productName || "（タイトルと原文から判断する）"}
原文に複数の商品があるときは、この商品を主役にする。

【原文】
${item.sourceExcerpt || "（原文なし。タイトルだけで分かる範囲で書き、分からない項目は空にする）"}

【過去記事】
${past}`;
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

/** 文章力のあるモデルで書く。JSONの形はAPI側に守らせる */
async function askWriter(prompt: string): Promise<Record<string, unknown>> {
  const params = {
    model: SITE_ARTICLE_MODEL,
    max_tokens: 16000,
    // SDK 0.30 の型に無い項目。そのままAPIに渡る
    output_config: {
      effort: "medium",
      format: { type: "json_schema", schema: { ...DRAFT_TOOL.input_schema, additionalProperties: false } },
    },
    messages: [{ role: "user", content: prompt }],
  };
  const message = await anthropic.messages.create(params as unknown as Anthropic.MessageCreateParamsNonStreaming, {
    timeout: 120_000,
    maxRetries: 0,
  });
  if (message.stop_reason !== "end_turn") throw new Error(`stop_reason: ${message.stop_reason}`);
  const text = message.content.map((c) => (c.type === "text" ? c.text : "")).join("");
  return JSON.parse(text) as Record<string, unknown>;
}

/** 予備。いつものモデルで書く */
async function askFallback(prompt: string): Promise<Record<string, unknown>> {
  const message = await anthropic.messages.create({
    model: CLAUDE_MODEL,
    max_tokens: 4000,
    tools: [DRAFT_TOOL],
    tool_choice: { type: "tool", name: "site_article" },
    messages: [{ role: "user", content: `${prompt}\n\nsite_article ツールで結果を返してください。` }],
  });
  const toolUse = message.content.find((c): c is Anthropic.ToolUseBlock => c.type === "tool_use");
  if (!toolUse) throw new Error("Claude が site_article ツールを返しませんでした");
  return toolUse.input as Record<string, unknown>;
}

export async function generateSiteDraft(item: QueuedItem): Promise<{ draft: SiteDraft; notes: string[] }> {
  const refs = await findPastReviews(item.productName || item.title);
  const prompt = buildPrompt(item, refs);
  const notes: string[] = [];
  let raw: Record<string, unknown>;
  try {
    raw = await askWriter(prompt);
  } catch (e) {
    console.error("[site-article] writer failed, falling back:", e);
    raw = await askFallback(prompt);
    notes.push("記事用のモデルが使えず、いつものモデルで書きました。文章が簡素かもしれません（「記事を作り直す」で再挑戦できます）");
  }
  return { draft: toSiteDraft(raw, item, refs), notes };
}

/** モデルの出力 → SiteDraft。モデルに任せない項目はここで決め直す */
export function toSiteDraft(raw: Record<string, unknown>, item: QueuedItem, refs: PastReview[]): SiteDraft {
  const src = item.sourceExcerpt || "";
  const date = str(raw.release_date);
  const releaseDate = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : /^\d{4}-\d{2}-\d{2}$/.test(item.releaseDate || "") ? item.releaseDate : "";
  const iceType = pick(raw.ice_type, SITE_ICE_TYPES, "不明");
  const capacity = str(raw.capacity);
  const priceNote = str(raw.price_note);
  return {
    maker: (str(raw.maker) || item.maker || "").replace(/^(セブン[‐-]イレブン)・ジャパン$/, "$1"),
    productName: str(raw.product_name) || item.productName || "",
    releaseDate: fixReleaseYear(releaseDate, src, item.publishedAt),
    releaseDateText: str(raw.release_date_text),
    kind: pick(raw.kind, SITE_KINDS, "新商品"),
    priceTax: str(raw.price_tax).replace(/,/g, "").replace(/\.\d+/, "").replace(/[^\d]/g, ""),
    // 表には「205円（税込）」と出るので、「税込」だけの補足は二重になる
    priceNote: priceNote.replace(/[（(]?税込[\d,.]*円?[）)]?/g, "").trim(),
    capacity: capacityInSource(capacity, src) ? capacity : "",
    iceType: iceTypeInSource(iceType, src) ? iceType : "不明",
    salesArea: str(raw.sales_area),
    salesChannel: str(raw.sales_channel),
    body: str(raw.body),
    refs: refs.filter((r) => str(raw.body).includes(r.path)),
  };
}

/** 全角数字→半角、空白除去。原文との突き合わせ用 */
function norm(s: string): string {
  return s
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/％/g, "%")
    .replace(/[\s　,，]/g, "");
}

/** 内容量が単位つき（1本・110ml）で原文にあるか。「1」だけだと原文のどこかに必ずある */
function capacityInSource(capacity: string, sourceText: string): boolean {
  const src = norm(sourceText).toLowerCase();
  return (norm(capacity).match(/\d[\d.]*[^\d×xX*・／/（）()]*/g) || []).every((c) => src.includes(c.toLowerCase()));
}

const UNITS = "円|ml|g|kcal|%|個|コ|本|枚|種類|種|層|倍|周年|億|万|箱|袋";

/** 「28%」「205円」が単位つきで文章にあるか。税込205.20円は205円とみなす */
function hasQty(text: string, num: string, unit: string): boolean {
  const u = unit === "個" || unit === "コ" ? "[個コ]" : unit.startsWith("種") ? "種" : unit;
  return new RegExp(`(?<![\\d.])${num.replace(".", "\\.")}(?:\\.\\d+)?${u}`, "i").test(text);
}

/** 記事の中のサイト内リンク */
const LINK = /\[([^\]\n]+)\]\((\/[^)\s]+)\)/g;

/** 記法を外した本文（字数・検査・検索用の説明文に使う） */
export function plainBody(body: string): string {
  return body.replace(LINK, "$1").replace(/^(##|-)\s+/gm, "");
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
  if (!capacityInSource(draft.capacity, sourceText)) out.push(`内容量「${draft.capacity}」が原文に見当たりません`);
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
  // 本文の数字は1文ずつ見る。原文にあればよし。過去記事にしか無い数字は、
  // その文が「いつの話か」を書いているときだけよしとする（今回の数字に見えると誤報になる）
  const pastText = norm(draft.refs.map((r) => `${r.title}\n${r.posted}\n${r.text}`).join("\n"));
  const seen = new Set<string>();
  for (const sentence of plainBody(draft.body).split(/(?<=。)|\n+/)) {
    const line = norm(sentence);
    for (const x of line.matchAll(new RegExp(`(\\d+(?:\\.\\d+)?)(${UNITS})`, "gi"))) {
      const label = x[0];
      if (/^1[本個コ]$/.test(label)) continue; // 「1本のなかで」のような言い回し
      if (seen.has(label) || hasQty(src, x[1], x[2])) continue;
      if (!hasQty(pastText, x[1], x[2])) out.push(`本文の「${label}」が原文に見当たりません`);
      else if (!/20\d\d年|昨年|昨シーズン|前回|これまで|当時|このとき|同じ年|でした|ました/.test(line)) out.push(`本文の「${label}」は過去の記事の数字です。今回の数字に読めないか確認してください`);
      else continue;
      seen.add(label);
    }
  }
  return out;
}

/** 本文の長さ・禁止語の検査（投稿できない理由） */
export function blockingSiteDraft(draft: SiteDraft): string[] {
  const out: string[] = [];
  if (!draft.maker.trim()) out.push("サイト: メーカー名が空です");
  if (!draft.productName.trim()) out.push("サイト: 商品名が空です");
  const len = plainBody(draft.body).replace(/\s/g, "").length;
  if (len < SITE_BODY_MIN) out.push(`サイト: 本文が短すぎます（${len}字）`);
  if (len > SITE_BODY_MAX) out.push(`サイト: 本文が長すぎます（${len}字）`);
  if (/https?:\/\//.test(draft.body)) out.push("サイト: 本文にURLが入っています");
  const paths = new Set(draft.refs.map((r) => r.path));
  for (const m of draft.body.matchAll(LINK)) if (!paths.has(m[2])) out.push(`サイト: リンク先が確認できません（${m[2]}）`);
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
    body: str(o.body).replace(/\r\n?/g, "\n").slice(0, 6000),
    refs: (Array.isArray(o.refs) ? o.refs : [])
      .slice(0, 5)
      .map((x: Record<string, unknown>) => ({ title: clip(x?.title, 120), path: clip(x?.path, 120), posted: clip(x?.posted, 12), text: str(x?.text).slice(0, 2200) }))
      .filter((x) => x.path.startsWith("/archives/")),
  };
}
