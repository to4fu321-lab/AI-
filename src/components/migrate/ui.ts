"use client";

/** アカウント引っ越しの画面で共通に使う部品（API の呼び方・見た目・日付） */

/** アカウント引っ越しの API を呼ぶ（失敗したら、画面に出せる日本語の理由つきで投げる） */
export async function api<T>(action: string, body: Record<string, unknown> = {}): Promise<T> {
  const res = await fetch(`/api/migrate/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `うまくいきませんでした（${res.status}）`);
  return json as T;
}

export const input = "w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-[16px] outline-none focus:border-emerald-400 dark:border-neutral-700 dark:bg-neutral-900";
export const card = "rounded-2xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900";
export const primary = "rounded-full bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-40";
export const ghost = "rounded-full bg-neutral-200/80 px-3 py-2 text-xs font-semibold text-neutral-700 disabled:opacity-40 dark:bg-neutral-800 dark:text-neutral-200";
export const shell = "min-h-dvh bg-neutral-50 pb-28 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100";

/** 日本の時刻での日付（YYYY/MM/DD） */
export const day = (iso: string | null) => (iso ? new Date(Date.parse(iso) + 9 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, "/") : "");
/** 日本の時刻での日時（MM/DD HH:mm） */
export const when = (iso: string) => new Date(Date.parse(iso) + 9 * 3600 * 1000).toISOString().slice(5, 16).replace("-", "/").replace("T", " ");
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Google の手続きから戻ってきたときの結果（URL で受け取るのは記号だけ。文はここで決める） */
export const RESULT_NOTICE: Record<string, string> = {
  login: "ログインしました。",
  connected: "メールアドレスをつなぎました。調べ始めています。",
};
export const RESULT_ERROR: Record<string, string> = {
  "not-configured": "Google Cloud の設定がまだです。",
  "login-required": "先にログインしてください。",
  "login-changed": "手続きの途中でログインが切れたか、別のアカウントに替わりました。ログインしてから、もう一度つないでください。",
  "bad-state": "手続きの確認ができませんでした。もう一度やり直してください。",
  denied: "Google で許可されませんでした。",
  "too-many": "つなげるメールアドレスの数の上限に達しています。",
  "no-token-key": "合言葉を守る鍵（MIGRATE_TOKEN_KEY）の設定がまだなので、つなげません。",
  scope: "メールを読む許可（読み取りのみ）を受け取れませんでした。もう一度つないで、チェックを入れて許可してください。",
  unverified: "メールアドレスの確認が済んでいない Google アカウントでは、ログインできません。",
  failed: "うまくいきませんでした。もう一度やり直してください。",
};

/** URL の結果の記号を読んで、URL から消す */
export function takeResult(): string | null {
  const p = new URLSearchParams(window.location.search);
  const result = p.get("result");
  if (result) {
    p.delete("result");
    const rest = p.toString();
    window.history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : ""));
  }
  return result;
}
