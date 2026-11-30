"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { AppState } from "@/lib/migrate/types";
import { ImapConnect } from "./ImapConnect";
import { api, card, message, primary, RESULT_ERROR, shell, takeResult } from "./ui";

/**
 * メールアドレスをつなぐページ。AI 秘書が add_mailbox で渡すリンクから来る。
 * Gmail は Google の許可の画面へ、それ以外は、このページでメールのパスワードを入れる（パスワードを AI 秘書の会話に書かせない）。
 * つないだら、すぐに調べ始める。終わったら、AI 秘書の会話に戻ってもらう
 */
export function AddApp() {
  const [state, setState] = useState<AppState | null>(null);
  const [type, setType] = useState<"gmail" | "other" | "">("");
  const [done, setDone] = useState("");
  const [error, setError] = useState("");

  const load = async () => {
    try {
      setState(await api<AppState>("state"));
    } catch (e) {
      setError(message(e));
    }
  };

  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("type");
    const result = takeResult();
    void (async () => {
      setType(t === "gmail" || t === "other" ? t : "");
      if (result === "connected") setDone("Gmail をつなぎました。調べ始めています。");
      else if (result && result !== "login") setError(RESULT_ERROR[result] ?? RESULT_ERROR.failed);
      await load();
    })();
  }, []);

  const then = `add:${type}`;
  return (
    <div className={shell}>
      <main className="mx-auto max-w-xl space-y-4 p-4">
        <h1 className="pt-4 text-xl font-black">メールアドレスをつなぐ</h1>
        {error && <p className="rounded-xl bg-rose-100 p-3 text-sm text-rose-800 dark:bg-rose-950 dark:text-rose-200">{error}</p>}
        {done && (
          <div className="rounded-xl bg-emerald-100 p-4 text-sm text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100">
            <p className="font-black">{done}</p>
            <p className="mt-1">AI 秘書の会話に戻ってください。ほかにもつなぐアドレスがあれば、続けてこのページで足せます。</p>
          </div>
        )}

        {!state ? (
          <p className="text-sm text-neutral-500">読み込んでいます…</p>
        ) : !state.user ? (
          <section className={card}>
            <p className="text-sm">まず、アカウント引っ越しにログインしてください（AI 秘書とつないだときと同じ Google アカウント）。ログインのあと、このページに戻ります。</p>
            <a className={`${primary} mt-3 inline-block`} href={`/api/migrate/oauth/login?${new URLSearchParams({ then })}`}>
              Google でログイン
            </a>
          </section>
        ) : (
          <>
            {state.mailboxes.length > 0 && (
              <section className={card}>
                <p className="text-xs font-semibold text-neutral-500">つないでいるアドレス</p>
                <ul className="mt-1 space-y-0.5 text-sm">
                  {state.mailboxes.map((m) => (
                    <li key={m.id} className="break-all">
                      {m.email}
                      <span className="ml-2 text-xs text-neutral-500">{m.scanning ? "調べています…" : m.last_scan ? "調べ終わりました" : ""}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {type !== "other" && (
              <section className={card}>
                <h2 className="text-base font-black">Gmail をつなぐ</h2>
                <p className="mt-1 text-xs text-neutral-500">Google の画面で、つなぎたい Gmail を選んで「許可」を押します。読むだけの許可で、メールを送ったり消したりはできません。パスワードは預かりません。</p>
                <a className={`${primary} mt-3 inline-block`} href={`/api/migrate/oauth/connect?${new URLSearchParams({ then: "add:gmail" })}`}>
                  Gmail をつなぐ
                </a>
              </section>
            )}

            {type !== "gmail" && (
              <section className={card}>
                <h2 className="text-base font-black">ほかのメールをつなぐ</h2>
                <p className="mt-1 text-xs text-neutral-500">Yahoo!メール・プロバイダのメール（OCN・@nifty など）・携帯会社のメールなど。</p>
                <ImapConnect
                  onDone={async (email) => {
                    setDone(`${email} をつなぎました。調べ始めています。`);
                    await load();
                  }}
                />
              </section>
            )}

            {type && (
              <button type="button" className="text-xs font-semibold underline" onClick={() => setType("")}>
                {type === "gmail" ? "Gmail 以外のメールをつなぐ" : "Gmail をつなぐ"}
              </button>
            )}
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
