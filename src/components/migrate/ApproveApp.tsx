"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { MoveRequestInfo } from "@/lib/migrate/move";
import type { AppState } from "@/lib/migrate/types";
import { api, card, ghost, message, primary, RESULT_ERROR, shell, takeResult } from "./ui";

/**
 * 登録アドレスの移し替えの承認ページ。AI 秘書が request_move で渡すリンクから来る。
 * 移し替えは、確認メールのコードを AI 秘書に渡すので、ここで本人が中身を見て押したときだけ始まる。
 * URL から受け取るのは申し込みの番号だけ。中身は、サーバーが覚えているものを出す
 */
export function ApproveApp() {
  const fromUrl = useRef<string | null>(null);
  const [req, setReq] = useState("");
  const [state, setState] = useState<AppState | null>(null);
  const [info, setInfo] = useState<MoveRequestInfo | null>(null);
  const [error, setError] = useState("");
  const [gone, setGone] = useState("");
  const [done, setDone] = useState("");
  const [busy, setBusy] = useState(false);

  const result = useRef<string | null>(null);
  useEffect(() => {
    if (fromUrl.current === null) {
      fromUrl.current = new URLSearchParams(window.location.search).get("req") ?? "";
      // 申し込みの番号は、読んだら URL から消す（履歴や共有で残さない）
      result.current = takeResult();
      window.history.replaceState(null, "", window.location.pathname);
    }
    const id = fromUrl.current;
    void (async () => {
      setReq(id);
      const r = result.current;
      if (r && r !== "login") setError(RESULT_ERROR[r] ?? RESULT_ERROR.failed);
      try {
        const s = await api<AppState>("state");
        setState(s);
        if (s.user) setInfo(await api<MoveRequestInfo>("moveRequestInfo", { req: id }));
      } catch (e) {
        setGone(message(e));
      }
    })();
  }, []);

  const decide = async (approve: boolean) => {
    setBusy(true);
    setError("");
    try {
      await api("moveDecide", { req, approve });
      setDone(approve ? "承認しました。AI 秘書の会話に戻って、「進めて」と伝えてください。60 分で自動的に終わります。" : "承認しませんでした。AI 秘書は、移し替えを始められません。");
      setInfo(null);
    } catch (e) {
      setError(message(e));
    }
    setBusy(false);
  };

  return (
    <div className={shell}>
      <main className="mx-auto max-w-xl space-y-4 p-4">
        <h1 className="pt-4 text-xl font-black">登録アドレスの移し替えの承認</h1>
        {error && <p className="rounded-xl bg-rose-100 p-3 text-sm text-rose-800 dark:bg-rose-950 dark:text-rose-200">{error}</p>}
        {done ? (
          <p className="rounded-xl bg-emerald-100 p-4 text-sm font-semibold text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100">{done}</p>
        ) : gone ? (
          <p className={card}>{gone}</p>
        ) : !state ? (
          <p className="text-sm text-neutral-500">読み込んでいます…</p>
        ) : !state.user ? (
          <section className={card}>
            <p className="text-sm">承認するには、アカウント引っ越しにログインしてください。ログインのあと、このページに戻ります。</p>
            <a className={`${primary} mt-3 inline-block`} href={`/api/migrate/oauth/login?${new URLSearchParams({ then: `approve:${req}` })}`}>
              Google でログイン
            </a>
          </section>
        ) : !info ? (
          <p className="text-sm text-neutral-500">読み込んでいます…</p>
        ) : (
          <>
            <section className={card}>
              <p className="text-sm">
                <b className="break-all">{info.assistant}</b> が、登録のメールアドレスを <b className="break-all">{info.newAccount}</b> へ移す作業を始めたいと言っています。
              </p>
              <p className="mt-3 text-xs font-semibold text-neutral-500">移す予定のサービス（大事な順に {info.services.length} 件）</p>
              <ul className="mt-1 space-y-0.5 text-sm">
                {info.services.map((s) => (
                  <li key={`${s.account}-${s.domain}`} className="break-all">
                    {s.domain}
                    <span className="ml-2 text-xs text-neutral-500">{s.account}</span>
                  </li>
                ))}
              </ul>
            </section>
            <section className={card}>
              <h2 className="text-sm font-black">承認すると、60 分のあいだ</h2>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-xs">
                <li>AI 秘書が、各サービスの設定ページで、登録のメールアドレスを書き換えます。ログインや本人確認は、あなたが行います。</li>
                <li>そのサービスから届いたアドレス変更の確認メールから、確認コードやリンクだけを AI 秘書に渡します（本文は渡しません）。</li>
                <li>銀行・カード・Google などのコードは渡さず、届いたことだけ知らせます。パスワードの再設定のメールは、どのサービスでも渡しません。</li>
                <li>いつでも、アカウント引っ越しのページで止められます。</li>
              </ul>
              <p className="mt-3 rounded-xl bg-amber-100 p-3 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-100">
                自分で AI 秘書に頼んだときだけ、承認してください。メールやメッセージで届いたリンクからこのページに来た場合は、承認しないでください。
              </p>
            </section>
            <div className="flex flex-wrap gap-3">
              <button type="button" className={primary} disabled={busy || info.services.length === 0} onClick={() => void decide(true)}>
                承認する
              </button>
              <button type="button" className={ghost} disabled={busy} onClick={() => void decide(false)}>
                承認しない
              </button>
            </div>
          </>
        )}
        <p className="pt-4 text-xs text-neutral-500">
          <Link href="/migrate" className="underline">
            アカウント引っ越しのページへ
          </Link>
        </p>
      </main>
    </div>
  );
}
