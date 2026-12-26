"use client";

import { useCallback, useEffect, useState } from "react";

interface QueuedItem {
  guid: string;
  title: string;
  link: string;
  corp: string;
  publishedAt: string;
  imageUrl?: string;
  releaseDate: string;
  productName: string;
  maker: string;
  price: string;
  region: string;
  text: string;
  blocking: string[];
  warnings: string[];
  sourceExcerpt: string;
  createdAt: string;
  images?: string[];
}

interface PostedSummary {
  guid: string;
  title: string;
  link: string;
  text: string;
  tweetId?: string;
  postedAt: string;
  route: string;
  ig?: string;
}

/** サイト（新作アイス情報ページ）に載せる内容。承認カードで確認・修正した値 */
interface SiteInput {
  maker: string;
  productName: string;
  releaseDate: string;
  /** サイト（conveniice.com）に作る記事の下書き。承認画面で確認・修正したもの */
  draft?: SiteDraft;
}

/** サイトの「新作アイス情報」に載せる記事。サーバー側（lib/site-article.ts）と同じ形 */
interface SiteDraft {
  maker: string;
  productName: string;
  releaseDate: string;
  releaseDateText: string;
  kind: string;
  priceTax: string;
  priceNote: string;
  capacity: string;
  iceType: string;
  salesArea: string;
  salesChannel: string;
  body: string;
  /** 記事に使った過去のレビュー（承認時の突き合わせに使う。画面では直さない） */
  refs?: { title: string; path: string; posted: string; text: string }[];
}
const SITE_KINDS = ["新商品", "期間限定", "再販・復刻", "リニューアル", "その他"];
const SITE_ICE_TYPES = ["アイスクリーム", "アイスミルク", "ラクトアイス", "氷菓", "その他", "不明"];

interface SiteRelease extends SiteInput {
  guid: string;
  link: string;
  imageUrl?: string;
  addedAt: string;
}

interface RunLog {
  at: string;
  mode: string;
  fetched: number;
  newCount: number;
  candidates: number;
  classified: number;
  posted: number;
  queued: number;
  skipped: number;
  errors: string[];
  durationMs: number;
  notes: string[];
}

interface RateStatus {
  canPost: boolean;
  reason?: string;
  todayCount: number;
  limit: number;
  autoPost: boolean;
}

interface QueueData {
  review: QueuedItem[];
  ready: QueuedItem[];
  posted: PostedSummary[];
  rejected: QueuedItem[];
  runs: RunLog[];
  counts: { ready: number; review: number };
  rate: RateStatus;
  site?: SiteRelease[];
}

/** X の文字数カウント近似（全角2・半角1） */
function tweetWeight(text: string): number {
  let w = 0;
  for (const ch of text) w += (ch.codePointAt(0) ?? 0) > 0xff ? 2 : 1;
  return w;
}

/** 投稿の重み付き文字数上限（config.ts の既定値と揃える）。X API v2 は Premium でも280が上限。 */
const MAX_TWEET_WEIGHT = 280;

const C = {
  bg: "#0f1115",
  card: "#171a21",
  border: "#262b36",
  sub: "#9aa0a6",
  accent: "#7cc2ff",
  warn: "#f2c94c",
  danger: "#ff7b72",
  ok: "#7ee787",
};

/**
 * VAPID公開鍵（base64url）を、pushManager.subscribe が受け取れる形に変える。
 */
function urlBase64ToArrayBuffer(base64: string): ArrayBuffer {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(normalized);
  // Uint8Array で返すと TypeScript の版によって BufferSource として
  // 受け取ってもらえないことがあるため、ArrayBuffer をそのまま返す。
  const buffer = new ArrayBuffer(raw.length);
  const view = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i++) view[i] = raw.charCodeAt(i);
  return buffer;
}

/**
 * 却下の理由。
 * 自由記述だけにすると集計できず、選択肢だけにすると実態が落ちる。
 * 定型を選んでもらい、必要なら一言添えてもらう形にする。
 */
const REJECT_REASONS: { code: string; label: string }[] = [
  { code: "not_ice", label: "アイスじゃない" },
  { code: "not_new", label: "新商品じゃない・既出" },
  { code: "wrong_facts", label: "情報が間違っている" },
  { code: "bad_text", label: "文面が良くない" },
  { code: "low_interest", label: "話題性が低い" },
  { code: "duplicate", label: "重複（投稿済み）" },
  { code: "timing", label: "タイミングが悪い" },
  { code: "other", label: "その他" },
];

type PushState =
  | "checking"
  | "unsupported"
  | "unconfigured"
  | "off"
  | "on"
  | "denied";

export default function AdminPage() {
  const [secret, setSecret] = useState("");
  const [authed, setAuthed] = useState(false);
  const [data, setData] = useState<QueueData | null>(null);
  const [tab, setTab] = useState<
    "review" | "ready" | "posted" | "site" | "rejected" | "runs"
  >(
    "review"
  );
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  /**
   * 画面の下に固定で出す進行・結果の表示。
   * 画面上部の message はスマホでボタン付近を見ているときに視界に入らない。
   * 「押したあと何が起きているのか」を、どこを見ていても分かる位置に出す。
   */
  const [toast, setToast] = useState<{
    kind: "progress" | "ok" | "error";
    text: string;
    link?: string;
    since?: number;
  } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  /** いま処理中のカード。ボタンの文言を「投稿中…」に変えるために持つ */
  const [busyGuid, setBusyGuid] = useState<string | null>(null);

  // 進行中は経過秒数を刻む。進んでいることが見えるだけで不安はかなり減る
  useEffect(() => {
    if (!toast || toast.kind !== "progress" || !toast.since) return;
    const since = toast.since;
    const id = window.setInterval(() => {
      setElapsed(Math.floor((Date.now() - since) / 1000));
    }, 500);
    return () => window.clearInterval(id);
  }, [toast]);

  // 成功の表示は自然に消す。失敗は消さない（見落とさせない）
  useEffect(() => {
    if (!toast || toast.kind !== "ok") return;
    const id = window.setTimeout(() => setToast(null), 8000);
    return () => window.clearTimeout(id);
  }, [toast]);
  const [pushState, setPushState] = useState<PushState>("checking");
  const [pushDevices, setPushDevices] = useState(0);
  const [manualUrl, setManualUrl] = useState("");
  const [ingesting, setIngesting] = useState(false);

  useEffect(() => {
    // URLのフラグメント（#k=…）から鍵を受け取る。
    // スマホのホーム画面にこのリンクを置けば、タップだけで開ける。
    //
    // クエリ（?k=…）ではなくフラグメントを使うのは、フラグメントが
    // サーバーに送信されないため。クエリだとVercelのアクセスログに
    // 鍵がそのまま残ってしまう。
    let key: string | null = null;
    try {
      const m = window.location.hash.match(/[#&]k=([^&]+)/);
      if (m) {
        key = decodeURIComponent(m[1]);
        // アドレスバーと履歴から鍵を消す（画面を見せた・共有した時の事故防止）
        window.history.replaceState(null, "", window.location.pathname);
      }
    } catch {
      /* noop */
    }

    if (!key) {
      try {
        key = localStorage.getItem("icebot_admin_secret");
      } catch {
        /* プライベートブラウジング等では無視 */
      }
    }

    if (key) {
      setSecret(key);
      setAuthed(true);
    }
  }, []);

  const load = useCallback(
    async (key: string) => {
      setLoading(true);
      setMessage("");
      try {
        const res = await fetch("/api/admin/queue", {
          headers: { "x-admin-secret": key },
          cache: "no-store",
        });
        if (res.status === 401) {
          setAuthed(false);
          setMessage("パスワードが違います");
          return;
        }
        if (!res.ok) {
          setMessage(`読み込み失敗: ${res.status}`);
          return;
        }
        setData(await res.json());
        setAuthed(true);
        try {
          localStorage.setItem("icebot_admin_secret", key);
        } catch {
          /* noop */
        }
      } catch (e) {
        setMessage(`通信エラー: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        setLoading(false);
      }
    },
    []
  );

  /**
   * 通知の状態を調べる。
   * ブラウザ側（許可・購読の有無）とサーバ側（登録済み端末）の両方を見ないと、
   * 「ONのつもりで届かない」状態に気づけない。
   */
  const checkPush = useCallback(async (key: string) => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
      setPushState("unsupported");
      return;
    }
    try {
      const res = await fetch("/api/admin/push", {
        headers: { "x-admin-secret": key },
      });
      const json = await res.json();
      setPushDevices(json.devices ?? 0);
      if (!json.configured) {
        setPushState("unconfigured");
        return;
      }
      if (Notification.permission === "denied") {
        setPushState("denied");
        return;
      }
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      const known: string[] = json.endpoints || [];
      setPushState(sub && known.includes(sub.endpoint) ? "on" : "off");
    } catch {
      setPushState("off");
    }
  }, []);

  /** この端末を通知先として登録する */
  async function enablePush() {
    setLoading(true);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        setPushState(perm === "denied" ? "denied" : "off");
        setMessage(
          "❌ 通知が許可されませんでした。ブラウザの設定から通知を許可してください"
        );
        return;
      }
      const keyRes = await fetch("/api/admin/push", {
        headers: { "x-admin-secret": secret },
      });
      const keyJson = await keyRes.json();
      if (!keyJson.configured) {
        setPushState("unconfigured");
        setMessage("❌ サーバ側のVAPID鍵が未設定です");
        return;
      }
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToArrayBuffer(keyJson.publicKey),
        });
      }
      const res = await fetch("/api/admin/push", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-secret": secret,
        },
        body: JSON.stringify({
          subscription: sub.toJSON(),
          label: navigator.userAgent.slice(0, 60),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setMessage(`❌ ${json.error}`);
        return;
      }
      setPushState("on");
      setPushDevices(json.devices ?? 1);
      setMessage("✅ この端末に通知を送るよう登録しました");
    } catch (e) {
      setMessage(`❌ ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoading(false);
    }
  }

  /** この端末への通知を止める */
  async function disablePush() {
    setLoading(true);
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        await fetch("/api/admin/push", {
          method: "DELETE",
          headers: {
            "Content-Type": "application/json",
            "x-admin-secret": secret,
          },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
        await sub.unsubscribe();
      }
      setPushState("off");
      setMessage("この端末への通知を止めました");
      await checkPush(secret);
    } catch (e) {
      setMessage(`❌ ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoading(false);
    }
  }

  /** 実際に1通送ってみる。届かない原因の切り分けはこれが一番早い。 */
  async function testPush() {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/push", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-secret": secret,
        },
        body: JSON.stringify({ test: true }),
      });
      const json = await res.json();
      setMessage(res.ok ? `📨 ${json.message}` : `❌ ${json.error}`);
    } catch (e) {
      setMessage(`❌ ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (authed && secret) {
      void load(secret);
      void checkPush(secret);
    }
  }, [authed, secret, load, checkPush]);

  /**
   * 自動投稿のON/OFFを切り替える。
   * ONにすると投稿待ちに溜まっている分から順に出ていくため、確認を挟む。
   */
  async function toggleAutoPost(next: boolean) {
    const waiting = data?.ready.length ?? 0;
    if (next) {
      const warn =
        waiting > 0
          ? `\n\n投稿待ちの${waiting}件が、次のスキャンから順に自動投稿されます。`
          : "";
      if (!confirm(`自動投稿をONにします。${warn}`)) return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-secret": secret,
        },
        body: JSON.stringify({ autoPost: next }),
      });
      const json = await res.json();
      setMessage(res.ok ? `✅ ${json.message}` : `❌ ${json.error}`);
      await load(secret);
    } catch (e) {
      setMessage(`❌ ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoading(false);
    }
  }

  function homeLink(): string {
    return `${window.location.origin}/admin#k=${encodeURIComponent(secret)}`;
  }

  /**
   * ホーム画面に置くためのリンクをクリップボードにコピーする。
   * このリンクを開けばパスワード入力なしで管理画面に入れる。
   */
  async function copyHomeLink() {
    const url = homeLink();
    try {
      await navigator.clipboard.writeText(url);
      setMessage(
        "リンクをコピーしました。スマホに送って開き、ブラウザの共有メニューから「ホーム画面に追加」してください"
      );
    } catch {
      window.prompt("このリンクをコピーしてください", url);
    }
  }

  /**
   * アドレスバーに一時的に鍵を戻す。
   *
   * PCのブラウザには「ホーム画面に追加」が無いため、リンクをスマホへ
   * 渡す必要がある。鍵を戻しておけば、ブラウザ標準の「QRコード」や
   * 「デバイスに送信」がそのまま使える（スマホでQRを読めば鍵つきで開く）。
   *
   * 出しっぱなしは危険なので3分で自動的に消す。
   */
  function exposeLinkForQr() {
    window.history.replaceState(null, "", `/admin#k=${encodeURIComponent(secret)}`);
    setMessage(
      "アドレスバーに鍵つきURLを戻しました。ブラウザのメニュー（⋮ または共有）から「QRコードを作成」を選び、スマホで読み取ってください。読み取った先で共有メニュー →「ホーム画面に追加」。3分で自動的にURLから鍵を消します"
    );
    window.setTimeout(() => {
      window.history.replaceState(null, "", "/admin");
      setMessage("URLから鍵を消しました");
    }, 180000);
  }

  async function act(
    item: QueuedItem,
    queue: "review" | "ready",
    action: "approve" | "reject",
    text?: string,
    reason?: string,
    memo?: string,
    target?: string,
    imageMode?: string,
    imagePickUrl?: string,
    imageUploadData?: string,
    xImageMode?: string,
    xImagePickUrl?: string,
    xImageUploadData?: string,
    site?: SiteInput,
    confirmDuplicate = false,
    confirmUnverified = false
  ) {
    const baseDest =
      target === "ig" ? "Instagram" : target === "both" ? "XとInstagram" : target === "none" ? "" : "X";
    const dest = site ? (baseDest ? `${baseDest}とサイト` : "サイト（新作アイス情報）") : baseDest;
    // 却下はカード側で理由を選ばせているので、ここでの確認は挟まない
    if (!confirmDuplicate && !confirmUnverified && action === "approve") {
      const siteLine = site
        ? `\n\n【サイトに載せる見出し】\n${siteHeading(site)}`
        : "";
      const body = target === "none" ? siteLine.trim() : `${text}${siteLine}`;
      if (!confirm(`このまま${dest}へ${target === "none" ? "掲載" : "投稿"}します:\n\n${body}`)) return;
    }

    setLoading(true);
    setBusyGuid(item.guid);
    setMessage("");
    setElapsed(0);
    setToast(
      action === "approve"
        ? { kind: "progress", text: `${dest}へ投稿しています…`, since: Date.now() }
        : { kind: "progress", text: "却下しています…", since: Date.now() }
    );
    try {
      const res = await fetch("/api/admin/action", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-secret": secret,
        },
        body: JSON.stringify({
          guid: item.guid,
          queue,
          action,
          text,
          reason,
          memo,
          target,
          imageMode,
          imagePickUrl,
          imageUploadData,
          xImageMode,
          xImagePickUrl,
          xImageUploadData,
          site,
          confirmDuplicate,
          confirmUnverified,
        }),
      });
      const json = await res.json();

      // 原文で裏が取れない数字がある。ここは1タップで通さない。
      // 誤情報が世に出ると、直すのに何倍も手間がかかる。
      if (res.status === 409 && json.needsFactConfirm) {
        setLoading(false);
        setToast(null);
        if (confirm(json.error)) {
          await act(item, queue, action, text, reason, memo, target, imageMode, imagePickUrl, imageUploadData, xImageMode, xImagePickUrl, xImageUploadData, site, confirmDuplicate, true);
        } else {
          setToast({ kind: "error", text: "投稿を取りやめました。原文を確認してから文面を直してください" });
        }
        return;
      }

      // 同じ商品を投稿済みの可能性。押した操作を握り潰さず、確認したうえで通す
      if (res.status === 409 && json.needsConfirm) {
        setLoading(false);
        setToast(null);
        if (confirm(json.error)) {
          await act(item, queue, action, text, reason, memo, target, imageMode, imagePickUrl, imageUploadData, xImageMode, xImagePickUrl, xImageUploadData, site, true, confirmUnverified);
        } else {
          setToast({ kind: "error", text: "投稿を取りやめました" });
        }
        return;
      }

      if (!res.ok) {
        // 失敗の表示は自動で消さない。「押しても何も起きない」に見えるのが一番まずい
        setToast({ kind: "error", text: json.error || "失敗しました" });
        setMessage(`❌ ${json.error}`);
      } else if (action === "approve") {
        const detail = [json.imageNote, json.igNote]
          .filter((n) => n && n !== "IGなし" && n !== "画像なし")
          .join(" / ");
        setToast({
          kind: "ok",
          text: `${json.action || "投稿しました"}${detail ? `（${detail}）` : ""}`,
          // 投稿そのものを開けるリンク。「本当に出たか」はこれで確かめられる
          link: json.tweetId ? `https://x.com/i/status/${json.tweetId}` : undefined,
        });
        setMessage(`✅ ${json.action}`);
      } else {
        setToast({ kind: "ok", text: json.action || "却下しました" });
        setMessage(`✅ ${json.action}`);
      }
      await load(secret);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setToast({ kind: "error", text: `通信に失敗しました: ${msg}。投稿されたかはXを確認してください` });
      setMessage(`❌ ${msg}`);
    } finally {
      setLoading(false);
      setBusyGuid(null);
    }
  }

  /**
   * 手動取得：発売情報のURLを渡し、取得→抽出→フォーマット生成→照合まで通して
   * 承認待ちに積む。人が「これはアイスだ」と判断して貼るため、取得元は限定せず、
   * 判定結果に関わらず必ず承認待ちへ入れる（本番の自動投稿ゲートは通さない）。
   */
  async function requeueManual() {
    const url = manualUrl.trim();
    if (!url) return;
    setIngesting(true);
    setMessage("");
    try {
      const res = await fetch("/api/admin/requeue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-secret": secret,
        },
        body: JSON.stringify({ url, manual: true }),
      });
      const json = await res.json();
      if (res.ok && json.ok) {
        const note = json.注記 ? `（${json.注記}）` : json.種類 ? `（${json.種類}）` : "";
        setMessage(`✅ 承認待ちに追加しました${note}`);
        setManualUrl("");
        setTab("review");
        await load(secret);
      } else {
        setMessage(`❌ ${json.error || json.理由 || "追加できませんでした"}`);
      }
    } catch (e) {
      setMessage(`❌ ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setIngesting(false);
    }
  }

  /**
   * すでにキューにある項目を、記事を取り直して商品ごとに分け直す。
   *
   * 「複数商品を分ける」仕組みを入れる前に積まれた項目は、
   * 2商品が1つの文面に詰め込まれたまま残っている。
   * 記事URLから取り直せば新しい判定で商品ごとに積まれるので、
   * 分かれたときだけ元の項目を却下する。
   */
  async function splitItem(item: QueuedItem, queue: "review" | "ready") {
    if (!confirm(`記事を取り直して商品ごとに分けます:\n${item.title}\n\n分かれた場合は元の項目を却下します。`)) return;
    setLoading(true);
    setMessage("");
    try {
      const res = await fetch("/api/admin/requeue", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-secret": secret },
        body: JSON.stringify({ url: item.link, manual: true }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setMessage(`❌ ${json.error || json.理由 || "取り直せませんでした"}`);
        return;
      }
      const n = Number(json.件数 || 1);
      if (n >= 2) {
        // 分かれたので元の項目は不要。理由つきで却下し、記録にも残す
        await fetch("/api/admin/action", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-admin-secret": secret },
          body: JSON.stringify({
            guid: item.guid,
            queue,
            action: "reject",
            reason: "other",
            memo: `商品ごとに${n}件へ分け直した`,
          }),
        });
        setMessage(`✅ ${n}件に分けました。元の項目は却下しています`);
      } else {
        setMessage("この記事は1商品と判定されました。文面を取り直しただけで、分けていません");
      }
      setTab("review");
      await load(secret);
    } catch (e) {
      setMessage(`❌ ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoading(false);
    }
  }

  /** 却下した項目を承認待ちへ戻す。 */
  async function restoreItem(guid: string) {
    setLoading(true);
    setMessage("");
    try {
      const res = await fetch("/api/admin/action", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-secret": secret },
        body: JSON.stringify({ guid, action: "restore" }),
      });
      const json = await res.json();
      setMessage(res.ok ? `✅ ${json.action}` : `❌ ${json.error}`);
      if (res.ok) setTab("review");
      await load(secret);
    } catch (e) {
      setMessage(`❌ ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoading(false);
    }
  }

  /** サイト（新作アイス情報ページ）から外す。投稿そのものには触らない */
  async function removeFromSite(r: SiteRelease) {
    if (!confirm(`サイトから外します:\n\n${siteHeading(r)}`)) return;
    setLoading(true);
    setMessage("");
    try {
      const res = await fetch("/api/admin/action", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-secret": secret },
        body: JSON.stringify({ guid: r.guid, action: "site_remove" }),
      });
      const json = await res.json();
      setMessage(res.ok ? `✅ ${json.action}` : `❌ ${json.error}`);
      await load(secret);
    } catch (e) {
      setMessage(`❌ ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoading(false);
    }
  }

  /** IG診断：手動取得欄のURLで、IGコンテナ作成だけ試して生の結果を表示（投稿はしない）。 */
  async function igSelftest() {
    const url = manualUrl.trim();
    if (!url) {
      setMessage("上の欄にURLを入れてから「IG診断」を押してください");
      return;
    }
    setIngesting(true);
    setMessage("IG診断中...");
    try {
      const res = await fetch(`/api/ig/selftest?url=${encodeURIComponent(url)}`, {
        headers: { "x-admin-secret": secret },
      });
      const json = await res.json();
      setMessage("IG診断結果: " + JSON.stringify(json.結果 ?? json));
    } catch (e) {
      setMessage(`❌ ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setIngesting(false);
    }
  }

  if (!authed) {
    return (
      <main style={{ maxWidth: 420, margin: "0 auto", padding: "80px 20px" }}>
        <h1 style={{ fontSize: 22 }}>🍦 管理画面</h1>
        <p style={{ color: C.sub, fontSize: 14 }}>
          ADMIN_SECRET または CRON_SECRET を入力してください。
          <br />
          一度入れればこの端末に保存されます。ログイン後に「ホーム画面用リンク」を
          コピーしておくと、次からタップだけで開けます。
        </p>
        <input
          type="password"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void load(secret)}
          style={{
            width: "100%",
            padding: 12,
            borderRadius: 8,
            border: `1px solid ${C.border}`,
            background: C.card,
            color: "#e8eaed",
            fontSize: 15,
          }}
        />
        <button
          onClick={() => void load(secret)}
          disabled={loading || !secret}
          style={{
            marginTop: 12,
            width: "100%",
            padding: 14,
            minHeight: 48,
            borderRadius: 8,
            border: "none",
            background: C.accent,
            color: "#0f1115",
            fontWeight: 700,
            fontSize: 15,
            cursor: "pointer",
          }}
        >
          {loading ? "確認中..." : "開く"}
        </button>
        {message && (
          <p style={{ color: C.danger, fontSize: 14 }}>{message}</p>
        )}
      </main>
    );
  }

  const tabs: { key: typeof tab; label: string; count: number }[] = [
    { key: "review", label: "承認待ち", count: data?.review.length ?? 0 },
    { key: "ready", label: "投稿待ち", count: data?.ready.length ?? 0 },
    { key: "posted", label: "投稿済み", count: data?.posted.length ?? 0 },
    { key: "site", label: "サイト掲載中", count: data?.site?.length ?? 0 },
    { key: "rejected", label: "却下", count: data?.rejected?.length ?? 0 },
    { key: "runs", label: "実行ログ", count: data?.runs.length ?? 0 },
  ];

  return (
    <main style={{ maxWidth: 860, margin: "0 auto", padding: "32px 16px 120px" }}>
      {toast && (
        <div
          role="status"
          onClick={() => toast.kind !== "progress" && setToast(null)}
          style={{
            position: "fixed",
            left: 12,
            right: 12,
            bottom: "max(12px, env(safe-area-inset-bottom))",
            zIndex: 1000,
            padding: "14px 16px",
            borderRadius: 12,
            background:
              toast.kind === "ok" ? "#173d2a" : toast.kind === "error" ? "#4a1d1d" : "#1e2633",
            border: `1px solid ${
              toast.kind === "ok" ? C.ok : toast.kind === "error" ? C.danger : C.accent
            }`,
            color: "#e8eaed",
            fontSize: 15,
            lineHeight: 1.5,
            boxShadow: "0 8px 24px rgba(0,0,0,0.45)",
            cursor: toast.kind === "progress" ? "default" : "pointer",
          }}
        >
          {toast.kind === "progress" && (
            <div
              style={{
                height: 3,
                borderRadius: 2,
                background: "#2b3442",
                overflow: "hidden",
                marginBottom: 10,
              }}
            >
              <div
                style={{
                  height: "100%",
                  width: "40%",
                  background: C.accent,
                  borderRadius: 2,
                  animation: "ice-slide 1.1s ease-in-out infinite",
                }}
              />
            </div>
          )}
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ fontSize: 18 }}>
              {toast.kind === "ok" ? "✅" : toast.kind === "error" ? "❌" : "⏳"}
            </span>
            <span style={{ flex: 1 }}>
              {toast.text}
              {toast.kind === "progress" && elapsed > 0 && (
                <span style={{ color: C.sub, marginLeft: 8 }}>{elapsed}秒</span>
              )}
            </span>
            {toast.kind !== "progress" && (
              <span style={{ color: C.sub, fontSize: 13 }}>✕</span>
            )}
          </div>
          {toast.link && (
            <a
              href={toast.link}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              style={{
                display: "inline-block",
                marginTop: 8,
                color: C.ok,
                fontWeight: 700,
                textDecoration: "underline",
              }}
            >
              投稿を開いて確認する →
            </a>
          )}
          <style>{`@keyframes ice-slide { 0% { transform: translateX(-100%); } 100% { transform: translateX(350%); } }`}</style>
        </div>
      )}
      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <h1 style={{ fontSize: 22, margin: 0 }}>🍦 アイス速報Bot 管理</h1>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            onClick={copyHomeLink}
            style={{
              padding: "8px 14px",
              minHeight: 40,
              borderRadius: 8,
              border: `1px solid ${C.border}`,
              background: C.card,
              color: C.sub,
              cursor: "pointer",
              fontSize: 13,
            }}
          >
            リンクをコピー
          </button>
          {pushState !== "unsupported" && (
            <button
              onClick={() =>
                pushState === "on" ? void disablePush() : void enablePush()
              }
              disabled={loading || pushState === "checking"}
              title={
                pushState === "unconfigured"
                  ? "サーバ側のVAPID鍵が未設定です"
                  : "承認待ちが増えたら、この端末に通知します"
              }
              style={{
                padding: "8px 14px",
                minHeight: 40,
                borderRadius: 8,
                border: `1px solid ${pushState === "on" ? C.accent : C.border}`,
                background: C.card,
                color: pushState === "on" ? C.accent : C.sub,
                cursor: "pointer",
                fontSize: 13,
              }}
            >
              {pushState === "on"
                ? `🔔 通知ON（${pushDevices}台）`
                : pushState === "denied"
                  ? "🔕 通知がブロック中"
                  : pushState === "unconfigured"
                    ? "🔕 通知は未設定"
                    : "🔔 通知をオンにする"}
            </button>
          )}
          {pushState === "on" && (
            <button
              onClick={() => void testPush()}
              disabled={loading}
              style={{
                padding: "8px 14px",
                minHeight: 40,
                borderRadius: 8,
                border: `1px solid ${C.border}`,
                background: C.card,
                color: C.sub,
                cursor: "pointer",
                fontSize: 13,
              }}
            >
              テスト送信
            </button>
          )}
          <button
            onClick={exposeLinkForQr}
            style={{
              padding: "8px 14px",
              minHeight: 40,
              borderRadius: 8,
              border: `1px solid ${C.border}`,
              background: C.card,
              color: C.sub,
              cursor: "pointer",
              fontSize: 13,
            }}
          >
            QR用に鍵を表示
          </button>
          <button
            onClick={() => void load(secret)}
            disabled={loading}
            style={{
              padding: "8px 16px",
              minHeight: 40,
              borderRadius: 8,
              border: `1px solid ${C.border}`,
              background: C.card,
              color: C.accent,
              cursor: "pointer",
              fontSize: 13,
            }}
          >
            {loading ? "更新中..." : "再読み込み"}
          </button>
        </div>
      </div>

      {message && (
        <p
          style={{
            background: C.card,
            border: `1px solid ${C.border}`,
            borderRadius: 8,
            padding: "10px 14px",
            fontSize: 14,
          }}
        >
          {message}
        </p>
      )}

      {data?.rate && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 14,
            flexWrap: "wrap",
            background: C.card,
            border: `1px solid ${data.rate.autoPost ? C.ok : C.border}`,
            borderRadius: 12,
            padding: "14px 18px",
            marginTop: 18,
          }}
        >
          <div style={{ flex: 1, minWidth: 200 }}>
            <div style={{ fontSize: 15, fontWeight: 700 }}>
              自動投稿{" "}
              <span style={{ color: data.rate.autoPost ? C.ok : C.warn }}>
                {data.rate.autoPost ? "ON" : "OFF"}
              </span>
            </div>
            <div style={{ fontSize: 12.5, color: C.sub, lineHeight: 1.6 }}>
              {data.rate.autoPost
                ? `本日 ${data.rate.todayCount} / ${data.rate.limit} 件。判定を全部通ったものは自動でXへ出ます`
                : "判定と投稿文の生成は動いています。Xへは出さず、投稿待ちに溜まります"}
            </div>
          </div>
          <button
            onClick={() => void toggleAutoPost(!data.rate.autoPost)}
            disabled={loading}
            style={{
              padding: "12px 22px",
              minHeight: 48,
              borderRadius: 999,
              border: "none",
              background: data.rate.autoPost ? C.card : C.ok,
              color: data.rate.autoPost ? C.warn : "#0f1115",
              boxShadow: data.rate.autoPost ? `inset 0 0 0 1px ${C.warn}` : "none",
              fontWeight: 700,
              fontSize: 14,
              cursor: "pointer",
            }}
          >
            {data.rate.autoPost ? "OFFにする" : "ONにする"}
          </button>
        </div>
      )}

      <div
        style={{
          background: C.card,
          border: `1px solid ${C.border}`,
          borderRadius: 12,
          padding: "14px 18px",
          marginTop: 18,
        }}
      >
        <div style={{ fontSize: 15, fontWeight: 700 }}>手動取得</div>
        <div style={{ fontSize: 12.5, color: C.sub, lineHeight: 1.6, marginTop: 2 }}>
          発売情報のURLを貼ると、取得・要約して投稿文を生成し、承認待ちに積みます（Xへは出しません）。
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
          <input
            type="url"
            inputMode="url"
            value={manualUrl}
            onChange={(e) => setManualUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !ingesting && manualUrl.trim()) void requeueManual();
            }}
            placeholder="https://..."
            style={{
              flex: 1,
              minWidth: 220,
              padding: "10px 12px",
              minHeight: 44,
              borderRadius: 8,
              border: `1px solid ${C.border}`,
              background: "#0f1115",
              color: "#e8eaed",
              fontSize: 15,
              boxSizing: "border-box",
            }}
          />
          <button
            onClick={() => void requeueManual()}
            disabled={ingesting || !manualUrl.trim()}
            style={{
              padding: "10px 20px",
              minHeight: 44,
              borderRadius: 8,
              border: "none",
              background: ingesting || !manualUrl.trim() ? C.card : C.accent,
              color: ingesting || !manualUrl.trim() ? C.sub : "#0f1115",
              boxShadow:
                ingesting || !manualUrl.trim() ? `inset 0 0 0 1px ${C.border}` : "none",
              fontWeight: 700,
              fontSize: 14,
              cursor: ingesting || !manualUrl.trim() ? "default" : "pointer",
              whiteSpace: "nowrap",
            }}
          >
            {ingesting ? "取得中..." : "取得して承認待ちへ"}
          </button>
          <button
            onClick={() => void igSelftest()}
            disabled={ingesting || !manualUrl.trim()}
            title="このURLの画像でIGコンテナ作成だけ試します（投稿はしません）"
            style={{
              padding: "10px 16px",
              minHeight: 44,
              borderRadius: 8,
              border: `1px solid ${C.border}`,
              background: C.card,
              color: C.sub,
              fontSize: 13,
              cursor: ingesting || !manualUrl.trim() ? "default" : "pointer",
              whiteSpace: "nowrap",
            }}
          >
            IG診断
          </button>
        </div>
      </div>

      <div style={{ display: "flex", gap: 8, margin: "20px 0", flexWrap: "wrap" }}>
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            style={{
              padding: "10px 18px",
              minHeight: 42,
              borderRadius: 999,
              border: `1px solid ${tab === t.key ? C.accent : C.border}`,
              background: tab === t.key ? "#1d2733" : C.card,
              color: tab === t.key ? C.accent : C.sub,
              cursor: "pointer",
              fontSize: 14,
            }}
          >
            {t.label} {t.count}
          </button>
        ))}
      </div>

      {tab === "review" &&
        (data?.review.length ? (
          data.review.map((item) => (
            <ReviewCard
              key={item.guid}
              item={item}
              queue="review"
              onAct={act}
              onSplit={splitItem}
              busy={loading}
              posting={busyGuid === item.guid}
            />
          ))
        ) : (
          <Empty text="承認待ちはありません。" />
        ))}

      {tab === "ready" &&
        (data?.ready.length ? (
          data.ready.map((item) => (
            <ReviewCard
              key={item.guid}
              item={item}
              queue="ready"
              onAct={act}
              onSplit={splitItem}
              busy={loading}
              posting={busyGuid === item.guid}
            />
          ))
        ) : (
          <Empty text="投稿待ちはありません（次のスキャンで自動投稿されます）。" />
        ))}

      {tab === "posted" &&
        (data?.posted.length ? (
          data.posted.map((p) => (
            <div key={p.guid} style={cardStyle}>
              <div style={{ fontSize: 12, color: C.sub }}>
                {new Date(p.postedAt).toLocaleString("ja-JP")} ・{" "}
                {p.route === "auto" ? "自動投稿" : "承認して投稿"}
              </div>
              <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
                <span style={badgeStyle(C.ok)}>X 投稿済み</span>
                {p.ig === "posted" && <span style={badgeStyle(C.ok)}>IG 投稿済み</span>}
                {p.ig === "skipped" && <span style={badgeStyle(C.sub)}>IG スキップ</span>}
                {p.ig === "failed" && <span style={badgeStyle(C.danger)}>IG 失敗</span>}
              </div>
              <p style={{ whiteSpace: "pre-wrap", margin: "8px 0" }}>{p.text}</p>
              {p.tweetId && (
                <a
                  href={`https://x.com/icemania/status/${p.tweetId}`}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: C.accent, fontSize: 13 }}
                >
                  Xで開く
                </a>
              )}
            </div>
          ))
        ) : (
          <Empty text="まだ投稿はありません。" />
        ))}

      {tab === "site" &&
        (data?.site?.length ? (
          <>
            <div style={{ fontSize: 12.5, color: C.sub, margin: "0 0 10px", lineHeight: 1.6 }}>
              新作アイス情報ページに出している一覧です（発売日の新しい順）。
              サイトへの反映は最大15分ほど遅れます。
            </div>
            {data.site.map((r) => (
              <div key={r.guid} style={{ ...cardStyle, display: "flex", gap: 12, alignItems: "flex-start" }}>
                {r.imageUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={r.imageUrl} alt=""
                    style={{ width: 72, height: 72, objectFit: "cover", borderRadius: 8, flexShrink: 0 }}
                  />
                )}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 700 }}>{siteHeading(r)}</div>
                  <a href={r.link} target="_blank" rel="noreferrer"
                    style={{ color: C.accent, fontSize: 12.5, wordBreak: "break-all" }}>
                    {r.link}
                  </a>
                  <div style={{ marginTop: 8 }}>
                    <button
                      onClick={() => void removeFromSite(r)}
                      disabled={loading}
                      style={{
                        padding: "8px 14px",
                        minHeight: 40,
                        borderRadius: 8,
                        border: `1px solid ${C.border}`,
                        background: "transparent",
                        color: C.danger,
                        cursor: "pointer",
                        fontSize: 13,
                      }}
                    >
                      サイトから外す
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </>
        ) : (
          <Empty text="サイトに載せている項目はまだありません。承認カードの「サイト」を選んで承認すると、ここに入ります。" />
        ))}

      {tab === "rejected" &&
        (data?.rejected?.length ? (
          data.rejected.map((item) => (
            <div key={item.guid} style={cardStyle}>
              <div style={{ fontSize: 12, color: C.sub }}>
                {item.corp} ・ 却下済み
              </div>
              <a
                href={item.link}
                target="_blank"
                rel="noreferrer"
                style={{ color: C.accent, fontSize: 14, wordBreak: "break-all" }}
              >
                {item.title}
              </a>
              <p style={{ whiteSpace: "pre-wrap", margin: "8px 0", fontSize: 14 }}>
                {item.text}
              </p>
              <button
                onClick={() => void restoreItem(item.guid)}
                disabled={loading}
                style={{
                  padding: "10px 18px",
                  minHeight: 42,
                  borderRadius: 8,
                  border: "none",
                  background: C.accent,
                  color: "#0f1115",
                  fontWeight: 700,
                  fontSize: 14,
                  cursor: "pointer",
                }}
              >
                承認待ちに戻す
              </button>
            </div>
          ))
        ) : (
          <Empty text="却下した項目はありません（保存期間内のもののみ表示）。" />
        ))}

      {tab === "runs" &&
        (data?.runs.length ? (
          data.runs.map((r, i) => (
            <div key={i} style={cardStyle}>
              <div style={{ fontSize: 12, color: C.sub }}>
                {new Date(r.at).toLocaleString("ja-JP")} ・ {r.mode} ・{" "}
                {(r.durationMs / 1000).toFixed(1)}秒
              </div>
              <div style={{ fontSize: 14, marginTop: 6 }}>
                取得 {r.fetched} / 新規 {r.newCount} / 候補 {r.candidates} / 判定{" "}
                {r.classified} / 投稿 {r.posted} / キュー {r.queued}
              </div>
              {r.notes.map((n, j) => (
                <div key={j} style={{ color: C.sub, fontSize: 13 }}>
                  ・{n}
                </div>
              ))}
              {r.errors.map((e, j) => (
                <div key={j} style={{ color: C.danger, fontSize: 13 }}>
                  ⚠ {e}
                </div>
              ))}
            </div>
          ))
        ) : (
          <Empty text="実行ログがありません。" />
        ))}
    </main>
  );
}

/** アップロード画像をブラウザ側で最大1080pxのJPEG dataURLに縮小する（送信を軽く）。 */
async function downscaleImage(file: File, maxSize = 1080): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("画像を読み込めませんでした"));
      i.src = url;
    });
    const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas未対応");
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL("image/jpeg", 0.85);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function igModeBtn(active: boolean): React.CSSProperties {
  return {
    padding: "8px 12px",
    minHeight: 40,
    borderRadius: 999,
    border: `1px solid ${active ? C.accent : C.border}`,
    background: active ? "#1d2733" : C.bg,
    color: active ? C.accent : C.sub,
    cursor: "pointer",
    fontSize: 13,
  };
}

function badgeStyle(color: string): React.CSSProperties {
  return {
    fontSize: 11,
    fontWeight: 700,
    padding: "2px 8px",
    borderRadius: 999,
    color,
    border: `1px solid ${color}`,
    background: "transparent",
    display: "inline-block",
  };
}

const cardStyle: React.CSSProperties = {
  background: C.card,
  border: `1px solid ${C.border}`,
  borderRadius: 12,
  padding: 16,
  marginBottom: 14,
};

function Empty({ text }: { text: string }) {
  return (
    <div style={{ ...cardStyle, color: C.sub, textAlign: "center" }}>{text}</div>
  );
}

/**
 * 本文からURLを落とす。
 *
 * X はリンクの付いた投稿が伸びにくいため、投稿文にURLは入れない。
 * 記事へはカード内のリンクから飛べるので、本文に置く必要がない。
 * すでにキューに入っている古い項目にもこの場で効かせる
 * （毎回手で消す作業が残ると、そのうち消し忘れる）。
 */
function stripUrls(text: string): string {
  const out: string[] = [];
  for (const line of (text || "").split("\n")) {
    const hadUrl = /https?:\/\/\S+/.test(line);
    // URLを抜いた跡に空白が二重に残らないようにする
    const cleaned = line
      .replace(/https?:\/\/\S+/g, "")
      .replace(/[ \u3000]{2,}/g, " ")
      .trimEnd();
    // URLだけの行は行ごと落とす。URL以外が残る行は残す。
    if (hadUrl && cleaned.trim() === "") continue;
    out.push(cleaned);
  }
  return out.join("\n").trim();
}

/**
 * 投稿できない文字が入っていないかを、押す前に画面で知らせるための簡易判定。
 *
 * 正となる判定はサーバー側（verify.ts の verifyFinalText）にある。
 * ここはあくまで前もって気づかせるための控え。
 * サーバー側を緩めたときは、こちらも合わせること。
 */
const EMOJI_ALL =
  /[\u{00A9}\u{00AE}\u{203C}\u{2049}\u{2122}\u{2139}\u{2300}-\u{23FF}\u{2500}-\u{27BF}\u{2B00}-\u{2BFF}\u{1F000}-\u{1FAFF}\u{20E3}]/gu;

/** 絵文字の上限。サーバー側の MAX_EMOJI と同じ値にしておくこと */
const EMOJI_LIMIT = 2;

function blockingHints(text: string): string[] {
  const out: string[] = [];
  const n = (text.match(EMOJI_ALL) || []).length;
  if (n > EMOJI_LIMIT) out.push(`絵文字が${n}個（上限${EMOJI_LIMIT}個）`);
  if (/https?:\/\/|www\./i.test(text)) out.push("URLが入っています");
  return out;
}

function ReviewCard({
  item,
  queue,
  onAct,
  onSplit,
  busy,
  posting,
}: {
  item: QueuedItem;
  queue: "review" | "ready";
  onAct: (
    item: QueuedItem,
    queue: "review" | "ready",
    action: "approve" | "reject",
    text?: string,
    reason?: string,
    memo?: string,
    target?: string,
    imageMode?: string,
    imagePickUrl?: string,
    imageUploadData?: string,
    xImageMode?: string,
    xImagePickUrl?: string,
    xImageUploadData?: string,
    site?: SiteInput
  ) => void;
  onSplit: (item: QueuedItem, queue: "review" | "ready") => void;
  busy: boolean;
  /** このカードがいま投稿処理中か。ボタンの文言を変える */
  posting: boolean;
}) {
  const [text, setText] = useState(stripUrls(item.text));
  const [showSource, setShowSource] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [memo, setMemo] = useState("");
  // 投稿先。既定は X のみ（これまでの挙動と同じ）
  const [postTarget, setPostTarget] = useState<"x" | "ig" | "both" | "none">("x");
  // サイト（新作アイス情報ページ）にも載せるか。既定は載せない（これまでの挙動と同じ）
  const [toSite, setToSite] = useState(false);
  const [siteMaker, setSiteMaker] = useState(item.maker || "");
  const [siteProduct, setSiteProduct] = useState(item.productName || "");
  const [siteDate, setSiteDate] = useState(
    /^\d{4}-\d{2}-\d{2}$/.test(item.releaseDate || "") ? item.releaseDate : ""
  );
  const siteMissing = toSite && (!siteMaker.trim() || !siteProduct.trim());
  // サイト用の記事（下書き）。「記事を作る」で Claude が原文から作り、ここで直してから送る
  const [siteDraft, setSiteDraft] = useState<SiteDraft | null>(null);
  const [siteDraftBusy, setSiteDraftBusy] = useState(false);
  const [siteDraftErr, setSiteDraftErr] = useState("");
  const [siteUnverified, setSiteUnverified] = useState<string[]>([]);
  const [siteConfigured, setSiteConfigured] = useState<boolean | null>(null);
  const siteBodyLen = (siteDraft?.body || "").replace(/\]\(\/[^)\s]+\)/g, "").replace(/^(##|-)\s+/gm, "").replace(/[\s[\]]/g, "").length;
  const siteDraftBad =
    toSite && !!siteDraft && (siteBodyLen < 120 || siteBodyLen > 2400 || !siteDraft.maker.trim() || !siteDraft.productName.trim());
  // サイトに載せるなら記事が必要（記事なしの旧方式は、EmDash未設定の保険としてサーバー側に残してある）
  const siteNeedsDraft = toSite && !siteDraft;
  async function makeSiteDraft() {
    setSiteDraftBusy(true);
    setSiteDraftErr("");
    try {
      const key = localStorage.getItem("icebot_admin_secret") || "";
      const res = await fetch("/api/admin/site-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-secret": key },
        body: JSON.stringify({ guid: item.guid, queue }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "記事を作れませんでした");
      setSiteDraft(json.draft);
      setSiteUnverified(json.unverified || []);
      setSiteConfigured(json.siteConfigured !== false);
      if (json.draft?.maker) setSiteMaker(json.draft.maker);
      if (json.draft?.productName) setSiteProduct(json.draft.productName);
      if (json.draft?.releaseDate) setSiteDate(json.draft.releaseDate);
    } catch (e) {
      setSiteDraftErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSiteDraftBusy(false);
    }
  }
  const setDraftField = (k: keyof SiteDraft, v: string) =>
    setSiteDraft((d) => (d ? { ...d, [k]: v } : d));
  // 投稿画像。X と IG で同じ画像を使う。既定はプレス画像（これまでの X の挙動と同じ）
  const igCandidates = Array.from(
    new Set([item.imageUrl, ...(item.images || [])].filter(Boolean))
  ) as string[];
  const [igMode, setIgMode] = useState<"none" | "upload" | "pick">(
    item.imageUrl ? "pick" : "none"
  );
  const [igPick, setIgPick] = useState(item.imageUrl || "");
  const [igData, setIgData] = useState("");
  const [igName, setIgName] = useState("");
  const [igErr, setIgErr] = useState("");
  // X画像（IGとは別に選べる）
  const [xImgMode, setXImgMode] = useState<"none" | "upload" | "pick">(
    item.imageUrl ? "pick" : "none"
  );
  const [xImgPick, setXImgPick] = useState(item.imageUrl || "");
  const [xImgData, setXImgData] = useState("");
  const [xImgName, setXImgName] = useState("");
  const [xImgErr, setXImgErr] = useState("");
  // IG は画像なしでは投稿できない
  const igNeedsImage =
    postTarget !== "x" &&
    postTarget !== "none" &&
    (igMode === "none" ||
      (igMode === "pick" && !igPick) ||
      (igMode === "upload" && !igData));
  const weight = tweetWeight(text);
  const over = weight > MAX_TWEET_WEIGHT;

  return (
    <div style={cardStyle}>
      <div style={{ fontSize: 12, color: C.sub }}>
        {item.corp} ・ 配信 {new Date(item.publishedAt).toLocaleString("ja-JP")}
        {item.releaseDate && ` ・ 発売 ${item.releaseDate}`}
      </div>
      <a
        href={item.link}
        target="_blank"
        rel="noreferrer"
        style={{ color: C.accent, fontSize: 14, wordBreak: "break-all" }}
      >
        {item.title}
      </a>

      {item.blocking.length > 0 && (
        <div style={{ marginTop: 10 }}>
          {item.blocking.map((b, i) => (
            <div key={i} style={{ color: C.danger, fontSize: 13 }}>
              🛑 {b}
            </div>
          ))}
        </div>
      )}
      {item.warnings.length > 0 && (
        <div style={{ marginTop: 10 }}>
          {item.warnings.map((w, i) => (
            <div key={i} style={{ color: C.warn, fontSize: 13 }}>
              ⚠ {w}
            </div>
          ))}
        </div>
      )}

      {item.imageUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={item.imageUrl}
          alt=""
          style={{
            maxWidth: "100%",
            maxHeight: 220,
            borderRadius: 8,
            marginTop: 12,
            display: "block",
          }}
        />
      )}

      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={6}
        style={{
          width: "100%",
          marginTop: 12,
          padding: 12,
          borderRadius: 8,
          border: `1px solid ${over ? C.danger : C.border}`,
          background: "#0f1115",
          color: "#e8eaed",
          fontSize: 15,
          lineHeight: 1.7,
          fontFamily: "inherit",
          boxSizing: "border-box",
          resize: "vertical",
        }}
      />
      <div style={{ fontSize: 12, color: over ? C.danger : C.sub }}>
        {weight} / {MAX_TWEET_WEIGHT}
        {blockingHints(text).map((h, i) => (
          <span key={i} style={{ color: C.danger, marginLeft: 10 }}>
            🛑 {h}（このままでは投稿できません）
          </span>
        ))}
      </div>

      <button
        onClick={() => setShowSource((v) => !v)}
        style={{
          marginTop: 8,
          background: "none",
          border: "none",
          color: C.sub,
          cursor: "pointer",
          padding: 0,
          fontSize: 13,
        }}
      >
        {showSource ? "▼ 原文を隠す" : "▶ 原文と突き合わせる"}
      </button>
      {showSource && (
        <pre
          style={{
            whiteSpace: "pre-wrap",
            fontSize: 12,
            color: C.sub,
            background: "#0f1115",
            border: `1px solid ${C.border}`,
            borderRadius: 8,
            padding: 12,
            maxHeight: 260,
            overflow: "auto",
          }}
        >
          {item.sourceExcerpt}
        </pre>
      )}

      <div
        style={{
          marginTop: 14,
          padding: "12px 14px",
          border: `1px solid ${C.border}`,
          borderRadius: 8,
        }}
      >
        <div style={{ fontSize: 13, fontWeight: 700 }}>投稿先</div>
        <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
          <button onClick={() => setPostTarget("x")} style={igModeBtn(postTarget === "x")}>
            X のみ
          </button>
          <button onClick={() => setPostTarget("ig")} style={igModeBtn(postTarget === "ig")}>
            Instagram のみ
          </button>
          <button onClick={() => setPostTarget("both")} style={igModeBtn(postTarget === "both")}>
            両方
          </button>
          <button
            onClick={() => {
              setPostTarget("none");
              setToSite(true);
            }}
            style={igModeBtn(postTarget === "none")}
            title="XにもInstagramにも投稿せず、サイトの新作アイス情報にだけ載せます"
          >
            SNSに投稿しない（サイトのみ）
          </button>
          <button
            onClick={() => setToSite((v) => !v)}
            style={igModeBtn(toSite)}
            title="新作アイス情報ページ（conveniice.com）にも載せます"
          >
            {toSite ? "✓ サイトにも載せる" : "＋ サイトにも載せる"}
          </button>
        </div>

        {toSite && (
          <div style={{ marginTop: 12, padding: "10px 12px", background: C.bg, borderRadius: 8 }}>
            <div style={{ fontSize: 12, color: C.sub, lineHeight: 1.6 }}>
              conveniice.com の「新作アイス 発売情報」に、この商品のページを1本作ります。
              原文から記事を作って、内容を確認・修正してから承認してください。
            </div>
            {!siteDraft && (
              <div style={{ marginTop: 10, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <button
                  onClick={() => void makeSiteDraft()}
                  disabled={siteDraftBusy || busy}
                  style={{ ...igModeBtn(true), minHeight: 44, padding: "10px 16px" }}
                >
                  {siteDraftBusy ? "記事を作っています…（30秒〜1分ほど）" : "サイト用の記事を作る"}
                </button>
                {siteDraftErr && <span style={{ color: C.danger, fontSize: 12.5 }}>❌ {siteDraftErr}</span>}
              </div>
            )}
            {siteDraft && (
              <div style={{ marginTop: 10 }}>
                {siteConfigured === false && (
                  <div style={{ color: C.warn, fontSize: 12.5, marginBottom: 8 }}>
                    ⚠ サイトへの接続（EMDASH_SITE_URL / EMDASH_API_TOKEN）が未設定です。承認しても記事は作られません
                  </div>
                )}
                <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "8px 10px", alignItems: "center" }}>
                  <label style={{ fontSize: 12.5, color: C.sub }}>メーカー</label>
                  <input value={siteDraft.maker} onChange={(e) => { setDraftField("maker", e.target.value); setSiteMaker(e.target.value); }} style={siteInputStyle()} />
                  <label style={{ fontSize: 12.5, color: C.sub }}>商品名</label>
                  <input value={siteDraft.productName} onChange={(e) => { setDraftField("productName", e.target.value); setSiteProduct(e.target.value); }} style={siteInputStyle()} />
                  <label style={{ fontSize: 12.5, color: C.sub }}>発売日</label>
                  <input type="date" value={siteDraft.releaseDate} onChange={(e) => { setDraftField("releaseDate", e.target.value); setSiteDate(e.target.value); }} style={siteInputStyle()} />
                  <label style={{ fontSize: 12.5, color: C.sub }}>発売日の表記</label>
                  <input value={siteDraft.releaseDateText} placeholder="空なら日付から（例：12月8日）。12月上旬／順次 など" onChange={(e) => setDraftField("releaseDateText", e.target.value)} style={siteInputStyle()} />
                  <label style={{ fontSize: 12.5, color: C.sub }}>区分</label>
                  <select value={siteDraft.kind} onChange={(e) => setDraftField("kind", e.target.value)} style={siteInputStyle()}>
                    {SITE_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
                  </select>
                  <label style={{ fontSize: 12.5, color: C.sub }}>価格（税込・数字）</label>
                  <input value={siteDraft.priceTax} inputMode="numeric" onChange={(e) => setDraftField("priceTax", e.target.value.replace(/[^\d]/g, ""))} style={siteInputStyle()} />
                  <label style={{ fontSize: 12.5, color: C.sub }}>価格の補足</label>
                  <input value={siteDraft.priceNote} placeholder="オープン価格／税抜◯円 など" onChange={(e) => setDraftField("priceNote", e.target.value)} style={siteInputStyle()} />
                  <label style={{ fontSize: 12.5, color: C.sub }}>内容量</label>
                  <input value={siteDraft.capacity} onChange={(e) => setDraftField("capacity", e.target.value)} style={siteInputStyle()} />
                  <label style={{ fontSize: 12.5, color: C.sub }}>種類別</label>
                  <select value={siteDraft.iceType} onChange={(e) => setDraftField("iceType", e.target.value)} style={siteInputStyle()}>
                    {SITE_ICE_TYPES.map((k) => <option key={k} value={k}>{k}</option>)}
                  </select>
                  <label style={{ fontSize: 12.5, color: C.sub }}>販売エリア</label>
                  <input value={siteDraft.salesArea} onChange={(e) => setDraftField("salesArea", e.target.value)} style={siteInputStyle()} />
                  <label style={{ fontSize: 12.5, color: C.sub }}>販売店</label>
                  <input value={siteDraft.salesChannel} onChange={(e) => setDraftField("salesChannel", e.target.value)} style={siteInputStyle()} />
                </div>
                <div style={{ fontSize: 12.5, color: C.sub, marginTop: 10 }}>本文（700〜1,200字が目安）。段落は空行で区切る。「## 」で見出し、「- 」で箇条書き、[文字](/archives/…) で過去記事へのリンク</div>
                <textarea
                  value={siteDraft.body}
                  onChange={(e) => setDraftField("body", e.target.value)}
                  rows={22}
                  style={{ ...siteInputStyle(), marginTop: 4, lineHeight: 1.7, resize: "vertical" }}
                />
                <div style={{ fontSize: 12, color: siteBodyLen < 120 || siteBodyLen > 2400 ? C.danger : C.sub, marginTop: 4 }}>
                  {siteBodyLen} 字
                </div>
                {siteUnverified.length > 0 && (
                  <div style={{ marginTop: 8 }}>
                    {siteUnverified.map((u, i) => (
                      <div key={i} style={{ color: C.warn, fontSize: 12.5 }}>⚠ {u}</div>
                    ))}
                    <div style={{ fontSize: 12, color: C.sub, marginTop: 4 }}>原文と突き合わせて、違っていれば直してください。承認時にもう一度確認が出ます</div>
                  </div>
                )}
                <div style={{ fontSize: 13, marginTop: 10 }}>
                  見出し：{siteHeading({ maker: siteDraft.maker, productName: siteDraft.productName, releaseDate: siteDraft.releaseDate })}
                </div>
                <div style={{ marginTop: 8 }}>
                  <button onClick={() => void makeSiteDraft()} disabled={siteDraftBusy || busy} style={igModeBtn(false)}>
                    {siteDraftBusy ? "作り直しています…" : "記事を作り直す"}
                  </button>
                </div>
              </div>
            )}
            {siteDraftBad && (
              <div style={{ fontSize: 12.5, color: C.danger, marginTop: 6 }}>
                ⚠ メーカー・商品名を入れ、本文を120〜2,400字にしてください
              </div>
            )}
          </div>
        )}

        <div style={{ fontSize: 12, color: C.sub, marginTop: 14, lineHeight: 1.6 }}>
          {postTarget === "none"
            ? "サイトの記事にはプレス画像（記事の主画像）を使います。"
            : "X と Instagram で別々の画像を選べます。既定はプレス画像。"}
          {postTarget !== "x" && postTarget !== "none" && " Instagram は画像が必須です。"}
        </div>

        {/* ---- X画像 ---- */}
        {postTarget !== "ig" && postTarget !== "none" && (
          <>
            <div style={{ fontSize: 13, fontWeight: 700, marginTop: 14 }}>X画像</div>
            <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
              <button onClick={() => { setXImgMode("none"); setXImgErr(""); }} style={igModeBtn(xImgMode === "none")}>
                画像なし
              </button>
              <button onClick={() => { setXImgMode("upload"); setXImgErr(""); }} style={igModeBtn(xImgMode === "upload")}>
                画像をアップロード
              </button>
            </div>
            {igCandidates.length > 0 ? (
              <div style={{ marginTop: 10 }}>
                <div style={{ fontSize: 12, color: C.sub, marginBottom: 6 }}>
                  候補から選ぶ
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {igCandidates.map((u) => {
                    const sel = xImgMode === "pick" && xImgPick === u;
                    return (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img key={u} src={u} alt=""
                        onClick={() => { setXImgMode("pick"); setXImgPick(u); setXImgErr(""); }}
                        style={{ width: 84, height: 84, objectFit: "cover", borderRadius: 8, cursor: "pointer",
                          border: `2px solid ${sel ? C.accent : C.border}`, opacity: sel ? 1 : 0.8, display: "block" }}
                      />
                    );
                  })}
                </div>
              </div>
            ) : (
              <div style={{ fontSize: 12.5, color: C.sub, marginTop: 8 }}>
                候補画像なし（アップロードで指定できます）
              </div>
            )}
            {xImgMode === "upload" && (
              <div style={{ marginTop: 10 }}>
                <input type="file" accept="image/*"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    setXImgErr("");
                    try { const d = await downscaleImage(f); setXImgData(d); setXImgName(f.name); }
                    catch (err) { setXImgErr(err instanceof Error ? err.message : String(err)); setXImgData(""); setXImgName(""); }
                  }}
                  style={{ fontSize: 13, color: C.sub }}
                />
                {xImgName && <div style={{ fontSize: 12, color: C.sub, marginTop: 6 }}>選択中: {xImgName}</div>}
                {xImgErr && <div style={{ fontSize: 12.5, color: C.danger, marginTop: 6 }}>⚠ {xImgErr}</div>}
                {xImgData && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={xImgData} alt=""
                    style={{ maxWidth: 180, maxHeight: 180, borderRadius: 8, marginTop: 8, display: "block", border: `1px solid ${C.border}` }}
                  />
                )}
              </div>
            )}
          </>
        )}

        {/* ---- Instagram画像 ---- */}
        {postTarget !== "x" && (
          <>
            <div style={{ fontSize: 13, fontWeight: 700, marginTop: 14 }}>Instagram画像</div>
            <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
              <button onClick={() => { setIgMode("none"); setIgErr(""); }} style={igModeBtn(igMode === "none")}>
                画像なし
              </button>
              <button onClick={() => { setIgMode("upload"); setIgErr(""); }} style={igModeBtn(igMode === "upload")}>
                画像をアップロード
              </button>
            </div>
            {igCandidates.length > 0 ? (
              <div style={{ marginTop: 10 }}>
                <div style={{ fontSize: 12, color: C.sub, marginBottom: 6 }}>
                  候補から選ぶ（クリックで選択・記事本文とプレス画像から）
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {igCandidates.map((u) => {
                    const sel = igMode === "pick" && igPick === u;
                    return (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img key={u} src={u} alt=""
                        onClick={() => { setIgMode("pick"); setIgPick(u); setIgErr(""); }}
                        style={{ width: 84, height: 84, objectFit: "cover", borderRadius: 8, cursor: "pointer",
                          border: `2px solid ${sel ? C.accent : C.border}`, opacity: sel ? 1 : 0.8, display: "block" }}
                      />
                    );
                  })}
                </div>
              </div>
            ) : (
              <div style={{ fontSize: 12.5, color: C.sub, marginTop: 8 }}>
                候補画像なし（アップロードで指定できます）
              </div>
            )}
            {igMode === "pick" && (
              <div style={{ fontSize: 12.5, color: C.sub, marginTop: 8 }}>
                選んだ画像を中央クロップして投稿します。
              </div>
            )}
            {igNeedsImage && (
              <div style={{ fontSize: 12.5, color: C.danger, marginTop: 8 }}>
                ⚠ Instagram に出すには画像が必要です
              </div>
            )}
            {igMode === "upload" && (
              <div style={{ marginTop: 10 }}>
                <input type="file" accept="image/*"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    setIgErr("");
                    try { const d = await downscaleImage(f); setIgData(d); setIgName(f.name); }
                    catch (err) { setIgErr(err instanceof Error ? err.message : String(err)); setIgData(""); setIgName(""); }
                  }}
                  style={{ fontSize: 13, color: C.sub }}
                />
                {igName && <div style={{ fontSize: 12, color: C.sub, marginTop: 6 }}>選択中: {igName}</div>}
                {igErr && <div style={{ fontSize: 12.5, color: C.danger, marginTop: 6 }}>⚠ {igErr}</div>}
                {igData && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={igData} alt=""
                    style={{ maxWidth: 180, maxHeight: 180, borderRadius: 8, marginTop: 8, display: "block", border: `1px solid ${C.border}` }}
                  />
                )}
              </div>
            )}
          </>
        )}
      </div>

      <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
        <button
          onClick={() =>
            onAct(
              item,
              queue,
              "approve",
              text,
              undefined,
              undefined,
              postTarget,
              igMode,
              igMode === "pick" ? igPick : undefined,
              igMode === "upload" ? igData : undefined,
              xImgMode,
              xImgMode === "pick" ? xImgPick : undefined,
              xImgMode === "upload" ? xImgData : undefined,
              toSite
                ? { maker: siteMaker.trim(), productName: siteProduct.trim(), releaseDate: siteDate, draft: siteDraft ?? undefined }
                : undefined
            )
          }
          disabled={
            busy ||
            (over && postTarget !== "none") ||
            igNeedsImage ||
            siteMissing ||
            siteNeedsDraft ||
            siteDraftBad ||
            (postTarget === "none" && !toSite) ||
            (igMode === "upload" && !igData) ||
            (igMode === "pick" && !igPick)
          }
          style={{
            flex: 1,
            padding: 14,
            minHeight: 48,
            borderRadius: 8,
            border: "none",
            background: over && postTarget !== "none" ? "#3a3f4b" : C.ok,
            color: "#0f1115",
            fontWeight: 700,
            cursor: over && postTarget !== "none" ? "not-allowed" : "pointer",
          }}
        >
          {posting
            ? "投稿しています…"
            : postTarget === "none"
              ? "承認してサイトに掲載"
              : postTarget === "x"
              ? `承認してX${toSite ? "・サイト" : ""}へ投稿`
              : postTarget === "ig"
                ? `承認してInstagram${toSite ? "・サイト" : ""}へ投稿`
                : `承認してX・Instagram${toSite ? "・サイト" : ""}へ投稿`}
        </button>
        <button
          onClick={() => setRejecting((v) => !v)}
          disabled={busy}
          style={{
            padding: "14px 22px",
            minHeight: 48,
            borderRadius: 8,
            border: `1px solid ${rejecting ? C.danger : C.border}`,
            background: C.card,
            color: C.danger,
            cursor: "pointer",
          }}
        >
          {rejecting ? "やめる" : "却下"}
        </button>
      </div>

      {/(prtimes\.jp|atpress\.ne\.jp)/.test(item.link) && !/#\d+$/.test(item.guid) && (
        <button
          onClick={() => onSplit(item, queue)}
          disabled={busy}
          title="1本のリリースに2商品以上ある場合、取り直して商品ごとに分けます"
          style={{
            marginTop: 10,
            padding: "8px 14px",
            minHeight: 40,
            borderRadius: 8,
            border: `1px solid ${C.border}`,
            background: "transparent",
            color: C.sub,
            cursor: "pointer",
            fontSize: 13,
          }}
        >
          商品ごとに分け直す
        </button>
      )}

      {rejecting && (
        <div
          style={{
            marginTop: 14,
            padding: 14,
            border: `1px solid ${C.border}`,
            borderRadius: 8,
          }}
        >
          <div style={{ fontSize: 13, color: C.sub, marginBottom: 10 }}>
            見送る理由を選んでください（あとで傾向を見て、拾い方や文面を直します）
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {REJECT_REASONS.map((r) => (
              <button
                key={r.code}
                onClick={() =>
                  onAct(item, queue, "reject", undefined, r.code, memo)
                }
                disabled={busy}
                style={{
                  padding: "10px 14px",
                  minHeight: 44,
                  borderRadius: 8,
                  border: `1px solid ${C.border}`,
                  background: C.bg,
                  color: "#e8eaed",
                  cursor: "pointer",
                  fontSize: 13,
                }}
              >
                {r.label}
              </button>
            ))}
          </div>
          <input
            value={memo}
            onChange={(e) => setMemo(e.target.value)}
            placeholder="ひとこと（任意）例: 価格が本文と違う / 表現が硬い"
            style={{
              marginTop: 10,
              width: "100%",
              padding: "10px 12px",
              minHeight: 44,
              borderRadius: 8,
              border: `1px solid ${C.border}`,
              background: C.bg,
              color: "#e8eaed",
              fontSize: 14,
              boxSizing: "border-box",
            }}
          />
        </div>
      )}
    </div>
  );
}

/**
 * 新作アイス情報ページの見出しと同じ形。
 * 例：ロッテ『クーリッシュ もぎたて巨峰』（9月21日発売）
 */
function siteHeading(r: SiteInput): string {
  const m = r.releaseDate.match(/^\d{4}-(\d{2})-(\d{2})$/);
  const date = m ? `（${Number(m[1])}月${Number(m[2])}日発売）` : "";
  return `${r.maker.trim()}『${r.productName.trim()}』${date}`;
}

function siteInputStyle(): React.CSSProperties {
  return {
    width: "100%",
    padding: "8px 10px",
    minHeight: 38,
    borderRadius: 8,
    border: `1px solid ${C.border}`,
    background: C.card,
    color: "#e8eaed",
    fontSize: 14,
    boxSizing: "border-box",
  };
}
