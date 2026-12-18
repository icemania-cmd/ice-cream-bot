import { NextResponse } from "next/server";
import { listSiteReleases } from "@/lib/store";

export const dynamic = "force-dynamic";

/**
 * conveniice.com の「新作アイス情報」ページが読む公開エンドポイント（読み取り専用・認証なし）。
 *
 *   GET /api/public/releases
 *
 * 返すのは承認画面で「サイト」を選んで承認した項目だけ。
 * 投稿文・原文・管理用の情報は含めない（公開してよいものだけ）。
 *
 * ---- 費用を増やさないための仕組み ----
 * ページを開くたびにここを呼ぶと、表示回数ぶん Vercel の関数と Upstash が動いてしまう。
 * そこで CDN キャッシュ（s-maxage）を付け、Vercel の CDN が15分間は同じ答えを返す。
 * 関数と Upstash が動くのは15分に1回程度（1日最大96回・各1コマンド）で、
 * ページの表示回数には比例しない。
 * stale-while-revalidate で、期限切れ直後も古い答えを即返しつつ裏で更新する。
 * サイト側（Cloudflare）でも同じくキャッシュしてから読むこと。
 */
const CACHE_SECONDS = 900;

export async function GET() {
  try {
    const items = (await listSiteReleases()).map((r) => ({
      maker: r.maker,
      productName: r.productName,
      releaseDate: r.releaseDate,
      link: r.link,
      imageUrl: r.imageUrl || null,
    }));
    return NextResponse.json(
      { updatedAt: new Date().toISOString(), items },
      {
        headers: {
          "Cache-Control": `public, s-maxage=${CACHE_SECONDS}, stale-while-revalidate=86400`,
          "Access-Control-Allow-Origin": "*",
        },
      }
    );
  } catch (e) {
    // 失敗はキャッシュさせない（次の表示で取り直せるように）
    return NextResponse.json(
      { error: "unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
