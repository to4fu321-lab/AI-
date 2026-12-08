"use client";

import { useEffect, useState } from "react";
import { appsScriptCode } from "./appsScript";

type SaverStatus = { hasKey: boolean; seenAt: number | null; active: boolean; saved: number; /** 画面が受け取った時刻 */ at?: number };

/**
 * ☁️ 無料の保存係（Google Apps Script）の設定。
 * つなぐと、保存（🌙 自動保存・📦 まとめて残す・📱 本体用・🔔 復活したら保存）の「運ぶ作業」を Google の無料のサーバーがする。
 * 2 時間連絡がなければ、今までどおり Vercel が保存する
 */
export function SaverPanel({ driveOn }: { driveOn: boolean }) {
  const [st, setSt] = useState<SaverStatus | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void fetch(`/api/thumbs/patrol?since=${Date.now()}`)
      .then((r) => r.json())
      .then((d: { saver?: SaverStatus }) => alive && d.saver && setSt({ ...d.saver, at: Date.now() }))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  if (!st) return null;

  const getCode = async (rotate: boolean) => {
    if (rotate && !confirm("合言葉を作り直しますか？（今動いている保存係は使えなくなるので、新しいコードを貼り直してください）")) return;
    setBusy(true);
    const r = await fetch("/api/thumbs/patrol", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ saver: rotate ? "rotate" : "key" }) })
      .then((x) => x.json())
      .catch(() => null);
    setBusy(false);
    if (!r?.key) return alert("合言葉を作れませんでした");
    setCode(appsScriptCode(location.origin, r.key));
    setSt((s) => (s ? { ...s, hasKey: true } : s));
    setCopied(false);
  };
  const copy = async () => {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      alert("コピーできませんでした。下の枠を長押しして全部選んでコピーしてください");
    }
  };
  const ago = st.seenAt ? Math.max(0, Math.round(((st.at ?? st.seenAt) - st.seenAt) / 60000)) : null;

  return (
    <div className="w-full space-y-1.5 rounded-lg bg-sky-50 px-2.5 py-2 text-[11px] text-sky-950 dark:bg-sky-950/30 dark:text-sky-100">
      <p className="font-bold">
        ☁️ 無料の保存係（Google Apps Script）
        <span className={`ml-1.5 rounded-full px-1.5 py-0.5 text-[10px] ${st.active ? "bg-emerald-600 text-white" : "bg-neutral-300 text-neutral-700 dark:bg-neutral-700 dark:text-neutral-200"}`}>
          {st.active ? "🟢 動いています" : st.hasKey && st.seenAt ? "⏸ 止まっています" : "未設定"}
        </span>
      </p>
      <p className="opacity-80">
        保存（🌙 自動保存・📦 まとめて残す・📱 本体用・🔔 復活したら保存）の「動画を運ぶ作業」を、あなたの Google アカウントの無料のサーバーがします。
        動画が Vercel を通らないので、<b>転送代がかかりません</b>。止まっているときは、今までどおり Vercel が保存します。
      </p>
      {st.seenAt && (
        <p className="opacity-70">
          最後の連絡：{ago! < 1 ? "たった今" : ago! < 60 ? `${ago} 分前` : `${Math.round(ago! / 60)} 時間前`}・運んだ本数 {st.saved} 本
        </p>
      )}
      {!driveOn && <p className="text-red-600 dark:text-red-300">先に「Google ドライブをつなぐ」をしてください（保存先が必要です）</p>}
      <div className="flex flex-wrap gap-1.5">
        <button type="button" disabled={busy} onClick={() => void getCode(false)} className="rounded-full bg-sky-600 px-3 py-1 font-bold text-white disabled:opacity-50">
          {code ? "コードを表示中" : "📋 設定用のコードを出す"}
        </button>
        {st.hasKey && (
          <button type="button" disabled={busy} onClick={() => void getCode(true)} className="rounded-full bg-white/70 px-3 py-1 font-semibold dark:bg-white/10">
            🔑 合言葉を作り直す
          </button>
        )}
      </div>
      {code && (
        <div className="space-y-1.5">
          <ol className="list-decimal space-y-0.5 pl-4">
            <li>
              下の「コピー」を押す → パソコンかスマホのブラウザで <b>script.google.com</b> を開き、「新しいプロジェクト」を作る
            </li>
            <li>最初から入っている文字を全部消して、コピーしたコードを貼り、💾 保存</li>
            <li>
              上の関数の選び欄で <b>setup</b> を選んで ▶ 実行 → 「権限を確認」→ 自分のアカウント →「詳細」→「（安全ではないページ）に移動」→「許可」
            </li>
            <li>あとは 10 分ごとに自動で動きます（この画面の状態が 🟢 になります）</li>
          </ol>
          <button type="button" onClick={() => void copy()} className="rounded-full bg-sky-600 px-3 py-1 font-bold text-white">
            {copied ? "✅ コピーしました" : "📋 コピー"}
          </button>
          <textarea readOnly value={code} rows={5} className="w-full rounded border border-sky-200 bg-white p-1.5 font-mono text-[10px] text-neutral-800 dark:border-sky-800 dark:bg-neutral-900 dark:text-neutral-200" />
          <p className="opacity-70">※ コードには合言葉が入っています。人に見せないでください。</p>
        </div>
      )}
    </div>
  );
}
