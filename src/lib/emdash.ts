import { plainBody, type SiteDraft } from "./site-article";

/**
 * conveniice.com（EmDash CMS）への書き込み。
 * 「新作アイス情報」コレクション（releases）に1商品1記事を作って公開する。
 *
 * 必要な環境変数（Vercel。Sensitive 指定はしないこと）:
 *   EMDASH_SITE_URL   例: https://www.conveniice.com
 *   EMDASH_API_TOKEN  管理画面 → 設定 → APIトークン で発行（スコープ content:write と media:write）
 *
 * どちらかが無ければ休眠（isEmdashConfigured() が false）。
 * 失敗しても X / Instagram の投稿は巻き戻さない（呼び出し側の方針）。
 */

const SITE_URL = (process.env.EMDASH_SITE_URL || "").replace(/\/+$/, "");
const TOKEN = process.env.EMDASH_API_TOKEN || "";

export function isEmdashConfigured(): boolean {
  return Boolean(SITE_URL && TOKEN);
}

export const RELEASES_COLLECTION = "releases";
const RELEASES_PATH = "/new-icecream";

async function api<T>(path: string, init: RequestInit): Promise<T> {
  const res = await fetch(`${SITE_URL}/_emdash/api${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "X-EmDash-Request": "1",
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* 本文がJSONでない */
  }
  if (!res.ok) {
    const msg = json?.error?.message || json?.error || text.slice(0, 200) || res.statusText;
    throw new Error(`EmDash ${path} ${res.status}: ${msg}`);
  }
  return (json?.data ?? json) as T;
}

/** 配信元の画像をサイトのメディアに保存する。失敗したら null（画像なしで記事を作る） */
export async function uploadImageFromUrl(
  url: string,
  alt: string
): Promise<{ id: string; url?: string } | null> {
  try {
    const src = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (ice-cream-bot)" } });
    if (!src.ok) return null;
    const contentType = (src.headers.get("content-type") || "image/jpeg").split(";")[0].trim();
    if (!contentType.startsWith("image/")) return null;
    const buf = Buffer.from(await src.arrayBuffer());
    if (buf.length === 0 || buf.length > 8 * 1024 * 1024) return null;
    return uploadImageBuffer(buf, contentType, alt);
  } catch (e) {
    console.error("[emdash] image fetch failed:", e);
    return null;
  }
}

export async function uploadImageBuffer(
  buf: Buffer,
  contentType: string,
  alt: string
): Promise<{ id: string; url?: string } | null> {
  try {
    const ext = contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg";
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(buf)], { type: contentType }), `release-${Date.now()}.${ext}`);
    form.append("alt", alt.slice(0, 200));
    form.append("deduplicate", "true");
    const item = await api<{ item: { id: string; url?: string } }>("/media", { method: "POST", body: form });
    const media = (item as any).item ?? item;
    return media?.id ? { id: media.id, url: media.url } : null;
  } catch (e) {
    console.error("[emdash] media upload failed:", e);
    return null;
  }
}

/**
 * 本文 → Portable Text（EmDash の本文の形式。ブロックの配列）。
 * REST API は Markdown の文字列を受け付けない（400: expected array, received string）。
 * Markdown を変換してくれるのは MCP / CLI 側だけなので、ここで配列にして送る。
 * 読む記法は「## 見出し」「- 箇条書き」「[文字](/サイト内のパス)」の3つと、空行区切りの段落だけ。
 */
export function bodyToPortableText(body: string) {
  // 見出しと箇条書きは1行で1ブロック。それ以外は空行まで続けて1段落
  const lines = body.replace(/^((?:##|-)\s+.*)$/gm, "\n\n$1\n\n").split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  return lines.map((line, i) => {
    const heading = /^##\s+/.test(line);
    const bullet = /^-\s+/.test(line);
    const text = line.replace(/^(##|-)\s+/, "");
    const markDefs: { _type: "link"; _key: string; href: string }[] = [];
    const children: { _type: "span"; _key: string; text: string; marks: string[] }[] = [];
    const add = (t: string, marks: string[]) => {
      if (t) children.push({ _type: "span", _key: `s${i}-${children.length}`, text: t, marks });
    };
    let at = 0;
    for (const m of text.matchAll(/\[([^\]\n]+)\]\((\/[^)\s]+)\)/g)) {
      add(text.slice(at, m.index), []);
      const _key = `l${i}-${markDefs.length}`;
      markDefs.push({ _type: "link", _key, href: m[2] });
      add(m[1], [_key]);
      at = m.index! + m[0].length;
    }
    add(text.slice(at), []);
    return {
      _type: "block",
      _key: `b${i}`,
      style: heading ? "h2" : "normal",
      ...(bullet ? { listItem: "bullet", level: 1 } : {}),
      markDefs,
      children,
    };
  });
}

function slugFor(draft: SiteDraft): string {
  const date = (draft.releaseDate || new Date().toISOString().slice(0, 10)).replace(/-/g, "");
  const rand = Math.random().toString(36).slice(2, 8);
  return `${date}-${rand}`;
}

export interface PublishedRelease {
  id: string;
  slug: string;
  url: string;
}

/**
 * 記事を作って公開する。
 * 1) 画像をメディアに保存（失敗しても続行）
 * 2) 記事を下書きで作成
 * 3) 公開
 */
export async function publishRelease(
  draft: SiteDraft,
  opts: { guid: string; imageUrl?: string; imageBuffer?: { buffer: Buffer; contentType: string } }
): Promise<PublishedRelease> {
  const title = `${draft.maker}『${draft.productName}』`;
  const alt = `${draft.maker} ${draft.productName}`;
  const media = opts.imageBuffer
    ? await uploadImageBuffer(opts.imageBuffer.buffer, opts.imageBuffer.contentType, alt)
    : opts.imageUrl
      ? await uploadImageFromUrl(opts.imageUrl, alt)
      : null;

  const description = `${title}${draft.releaseDateText || draft.releaseDate ? `（${draft.releaseDateText || draft.releaseDate}発売）` : ""}の発売情報。${plainBody(draft.body).replace(/\s+/g, " ").slice(0, 80)}`;

  const created = await api<{ item: { id: string; slug: string }; _rev?: string }>(`/content/${RELEASES_COLLECTION}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      slug: slugFor(draft),
      data: {
        title,
        featured_image: media ? { id: media.id } : null,
        content: bodyToPortableText(draft.body),
        maker_name: draft.maker,
        product_name: draft.productName,
        // 空文字は日付の形式検査（YYYY-MM-DD）で弾かれるので、不明なら null を送る
        release_date: draft.releaseDate || null,
        release_date_text: draft.releaseDateText,
        price_tax: draft.priceTax,
        price_note: draft.priceNote,
        capacity: draft.capacity,
        ice_type: draft.iceType,
        sales_area: draft.salesArea,
        sales_channel: draft.salesChannel,
        kind: draft.kind,
        source_guid: opts.guid,
      },
      seo: { description: description.slice(0, 160) },
    }),
  });
  const item = created?.item;
  if (!item?.id) throw new Error("EmDash: 記事の作成に失敗しました（IDが返りません）");

  await api(`/content/${RELEASES_COLLECTION}/${item.id}/publish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(created._rev ? { _rev: created._rev } : {}),
  });

  return { id: item.id, slug: item.slug, url: `${SITE_URL}${RELEASES_PATH}/${item.slug}.html` };
}
