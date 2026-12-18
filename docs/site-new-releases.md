# 新作アイス情報ページ（conveniice.com）への表示

承認画面で「＋ サイトにも載せる」を選んで承認した項目を、
conveniice.com の新作アイス情報ページ（`/archives/blog/new-conveni_icecream`）に表示する仕組み。

## 流れ

1. 承認カードで「＋ サイトにも載せる」を押す → メーカー・商品名・発売日を確認して承認
2. bot が Redis の `v2:site:releases`（HASH, guid → JSON）に保存
3. サイトが `GET https://ice-cream-bot.vercel.app/api/public/releases` を読んで、
   ページの既存本文の上に差し込む

外したいときは管理画面の「サイト掲載中」タブ →「サイトから外す」。

- 自動投稿（cron）された項目はサイトに載らない。Instagram と同じく「人が承認時に選んだものだけ」。
- 掲載は最大120件。超えたら発売日の古いものから外れる。
- X・Instagram の投稿が成功したあとに保存する。サイト掲載の失敗で投稿は巻き戻さない。

## 公開エンドポイント

`GET /api/public/releases`（認証なし・読み取り専用）

```json
{
  "updatedAt": "2026-12-18T08:00:00.000Z",
  "items": [
    {
      "maker": "ロッテ",
      "productName": "クーリッシュ もぎたて巨峰",
      "releaseDate": "2026-09-21",
      "link": "https://prtimes.jp/main/html/rd/p/....html",
      "imageUrl": "https://prcdn.freetls.fastly.net/...jpg"
    }
  ]
}
```

投稿文・原文・管理用の情報は返さない。

## 費用の抑え方

- **Vercel / Upstash**：`Cache-Control: public, s-maxage=900, stale-while-revalidate=86400`。
  Vercel の CDN が15分間同じ答えを返すので、関数と Upstash が動くのは
  ページの表示回数に関係なく 15分に1回程度（1日最大96回・Upstash は各1コマンド）。
  デプロイ後、レスポンスヘッダの `x-vercel-cache` が `HIT` になることを確認すること。
- **Cloudflare（サイト側）**：データは D1 に入れない。D1 の読み取りは増えない。
  Worker からの取得は下の例のように Cloudflare 側でもキャッシュする。

## サイト側の組み込み例（EmDash / Astro）

slug が `new-conveni_icecream` のページだけ、本文の前にこの部品を差し込む。
表示の形は既存の手書き部分に合わせている。

```
### メーカー『商品名』（M月D日発売）
[詳細はこちら](リンク)
![商品名](画像)
```

```astro
---
// src/components/BotNewReleases.astro
const API = "https://ice-cream-bot.vercel.app/api/public/releases";

type Item = {
  maker: string;
  productName: string;
  releaseDate: string;
  link: string;
  imageUrl: string | null;
};

let items: Item[] = [];
try {
  // Cloudflare 側でも15分キャッシュ（ページ表示ごとに bot を呼ばない）
  const res = await fetch(API, { cf: { cacheTtl: 900, cacheEverything: true } } as RequestInit);
  if (res.ok) items = ((await res.json()) as { items: Item[] }).items ?? [];
} catch {
  // 読めないときは何も出さない（既存の本文はそのまま表示される）
}

function heading(i: Item) {
  const m = i.releaseDate.match(/^\d{4}-(\d{2})-(\d{2})$/);
  const date = m ? `（${Number(m[1])}月${Number(m[2])}日発売）` : "";
  return `${i.maker}『${i.productName}』${date}`;
}
---
{items.map((i) => (
  <section>
    <h3>{heading(i)}</h3>
    <p><a href={i.link} target="_blank" rel="noopener">詳細はこちら</a></p>
    {i.imageUrl && <img src={i.imageUrl} alt={i.productName} loading="lazy" />}
  </section>
))}
```

注意：

- 画像は PR TIMES / @Press の画像を直接読み込んでいる（ホットリンク）。
  先方の都合で消える・差し替わることがある。
- 手書きの既存エントリと同じ商品を承認した場合は二重に出る。
  承認時に「サイトにも載せる」を押さないか、手書き側を消す。
