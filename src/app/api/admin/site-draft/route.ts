import { NextRequest, NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { getQueued, type QueueName } from "@/lib/store";
import { generateSiteDraft, checkSiteDraft } from "@/lib/site-article";
import { isEmdashConfigured } from "@/lib/emdash";

export const dynamic = "force-dynamic";
export const maxDuration = 240;

/**
 * 承認待ちの項目から、サイト（新作アイス情報）用の記事の下書きを作る。
 * POST { guid, queue }
 * 返すのは下書きと「原文で確認できない数字」の一覧。
 * ここでは何も保存しない。人が承認画面で直してから /api/admin/action に送る。
 */
export async function POST(request: NextRequest) {
  if (!isAdmin(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const body = await request.json();
    const guid: string = body.guid;
    const queue: QueueName = body.queue === "ready" ? "ready" : "review";
    if (!guid) return NextResponse.json({ error: "guid は必須です" }, { status: 400 });

    const item = await getQueued(queue, guid);
    if (!item) {
      return NextResponse.json({ error: "対象が見つかりません（期限切れか処理済み）" }, { status: 404 });
    }
    const { draft, notes } = await generateSiteDraft(item);
    const unverified = [...notes, ...checkSiteDraft(draft, item.sourceExcerpt || "", item.publishedAt)];
    return NextResponse.json({ ok: true, draft, unverified, siteConfigured: isEmdashConfigured() });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
