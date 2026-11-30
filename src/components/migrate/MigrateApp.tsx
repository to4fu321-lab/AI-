"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { Grant } from "@/lib/migrate/grants";
import type { AppState, Mailbox } from "@/lib/migrate/types";
import { GraduationPanel } from "./GraduationPanel";
import { api, card, day, ghost, input, message, primary, RESULT_ERROR, RESULT_NOTICE, shell, takeResult, when } from "./ui";

/**
 * アカウント引っ越しの画面。
 *
 * このサービスは、つないだ AI 秘書（Muse など）が主役。整理・移し替え・卒業の判断と操作は、AI 秘書との会話で行う。
 * この画面は、それを AI 秘書を通さずに確かめるための 1 枚だけ：
 *   つないでいるメールアドレスと調べの様子・AI 秘書がしたことの記録・卒業までの進み具合・設定・困ったときに全部止める
 */
export function MigrateApp() {
  const [state, setState] = useState<AppState | null>(null);
  const [fatal, setFatal] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [origin, setOrigin] = useState("");

  const reload = useCallback(async () => {
    try {
      setState(await api<AppState>("state"));
    } catch (e) {
      setFatal(message(e));
    }
  }, []);

  useEffect(() => {
    // 読み込みと、Google の許可画面から戻ってきたときのお知らせ（URL からは消しておく）
    const start = async () => {
      setOrigin(window.location.origin);
      const result = takeResult();
      if (result && RESULT_NOTICE[result]) setNotice(RESULT_NOTICE[result]);
      else if (result) setError(RESULT_ERROR[result] ?? RESULT_ERROR.failed);
      await reload();
    };
    void start();
  }, [reload]);

  // サーバーが調べている間と、AI 秘書が移し替えを進めている間は、数秒ごとに読み直す（画面を閉じても、サーバーでは続く）
  const busy = !!state?.mailboxes.some((m) => m.scanning) || !!state?.move;
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => void reload(), 4000);
    return () => clearInterval(timer);
  }, [busy, reload]);

  const act = async (action: string, body: Record<string, unknown>) => {
    setError("");
    try {
      await api(action, body);
    } catch (e) {
      setError(message(e));
    }
    await reload();
  };

  if (fatal) return <main className="mx-auto max-w-2xl p-6 text-sm font-semibold text-red-600">{fatal}</main>;
  const ready = !!state && state.setup.db && state.setup.google;

  return (
    <div className={shell}>
      <header className="mx-auto max-w-2xl px-4 pt-[max(1.25rem,env(safe-area-inset-top))]">
        <Link href="/apps" className="text-xs font-semibold text-neutral-500">
          ‹ アプリ一覧
        </Link>
        <h1 className="mt-1 text-2xl font-black tracking-tight">📬 アカウント引っ越し</h1>
        <p className="mt-1 text-sm text-neutral-500">AI 秘書が、いくつものメールアドレスの整理と、古いアドレスからの引っ越しを代わりに進めます。ここでは、AI 秘書がしたことを確かめられます。</p>
      </header>

      <main className="mx-auto mt-4 max-w-2xl space-y-4 px-4">
        {notice && (
          <button type="button" onClick={() => setNotice("")} className="w-full rounded-2xl bg-sky-100 p-3 text-left text-sm font-semibold text-sky-800 dark:bg-sky-950 dark:text-sky-200">
            {notice} ✕
          </button>
        )}
        {error && (
          <button type="button" onClick={() => setError("")} className="w-full rounded-2xl bg-red-100 p-3 text-left text-sm font-semibold text-red-800 dark:bg-red-950 dark:text-red-200">
            {error} ✕
          </button>
        )}

        {!state ? (
          <p className="text-sm text-neutral-500">読み込んでいます…</p>
        ) : !ready ? (
          <p className={card}>準備中です（サーバーの設定が済んでいません）。</p>
        ) : !state.user ? (
          <section className={card}>
            <h2 className="text-base font-black">ログイン</h2>
            <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-300">Google アカウントでログインします。ここで受け取るのは、名前とメールアドレスだけです。</p>
            <button type="button" className={`${primary} mt-3`} onClick={() => window.location.assign("/api/migrate/oauth/login")}>
              Google でログイン
            </button>
          </section>
        ) : (
          <>
            <p className="flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-500">
              <span className="break-all">{state.user.email} でログイン中</span>
              <button type="button" className="font-semibold underline" onClick={() => void act("logout", {})}>
                ログアウト
              </button>
            </p>

            <StartCard state={state} origin={origin} />

            {state.move && <MoveProgress move={state.move} reload={reload} setError={setError} />}

            <MailboxesCard state={state} act={act} />

            <ActivityCard state={state} />

            <SettingsCard state={state} act={act} />

            <AgentsPanel state={state} origin={origin} reload={reload} setError={setError} />

            <p className="pt-4 text-center text-xs text-neutral-400">
              <button
                type="button"
                className="underline"
                onClick={() =>
                  confirm("アカウントを削除します。つないだメールの許可を取り消し、記録・AI 秘書とのつながり・覚えた要望をすべて消します。元には戻せません。") &&
                  void act("deleteAccount", {})
                }
              >
                アカウントを削除する
              </button>
            </p>
          </>
        )}
      </main>
    </div>
  );
}

/** はじめに：AI 秘書とつなぐ（まだつないでいないとき）／話しかけ方の例（つないだあと） */
function StartCard({ state, origin }: { state: AppState; origin: string }) {
  const url = state.mcpUrl ?? `${origin}/api/mcp/migrate`;
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const connected = state.grants.length > 0;
  return (
    <section className={`${card} ${connected ? "" : "border-emerald-400 dark:border-emerald-600"}`}>
      <h2 className="text-base font-black">{connected ? "AI 秘書への頼み方" : "はじめに：AI 秘書とつなぐ"}</h2>
      {!connected && (
        <>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm">
            <li>AI 秘書（Muse など）のコネクタの設定で、下の URL を追加する</li>
            <li>出てきたページで、Google でログインして「許可する」</li>
            <li>AI 秘書に「メールの整理をしたい」と話しかける</li>
          </ol>
          <code className="mt-3 block break-all rounded-lg bg-neutral-100 p-3 text-sm dark:bg-neutral-800">{url}</code>
          <button type="button" className={`${primary} mt-2`} onClick={() => void copy()}>
            {copied ? "コピーしました" : "URL をコピー"}
          </button>
        </>
      )}
      <p className="mt-3 text-xs font-semibold text-neutral-600 dark:text-neutral-300">話しかけ方の例</p>
      <ul className="mt-1 space-y-1 text-sm">
        <li>「メールの整理をしたい。古いアドレスもつなぎたい」</li>
        <li>「毎朝、アカウント引っ越しの様子を見て、提案があれば教えて」</li>
        <li>「広告メールを止めて」「古いアドレスから、新しいアドレスに移したい」</li>
      </ul>
      {connected && (
        <p className="mt-3 text-xs text-neutral-500">
          ほかの AI 秘書をつなぐときは、この URL を追加します：<code className="break-all">{url}</code>
        </p>
      )}
    </section>
  );
}

/** つないでいるメールアドレスと、調べの様子・卒業までの進み具合 */
function MailboxesCard({ state, act }: { state: AppState; act: (action: string, body: Record<string, unknown>) => Promise<void> }) {
  const status = (m: Mailbox) =>
    m.scanning
      ? `調べています…（ここまで ${m.scanned.toLocaleString()} 通）`
      : m.error
        ? m.error
        : m.last_scan
          ? `${day(m.last_scan)} に調べました（記録 ${m.scanned.toLocaleString()} 通）`
          : "まだ調べていません";
  return (
    <section className={card}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-black">つないでいるメールアドレス</h2>
        <Link href="/migrate/add" className={ghost}>
          ＋ つなぐ
        </Link>
      </div>
      <p className="mt-1 text-xs text-neutral-500">読むのは、差出人・件名・日付などのヘッダだけです（例外は 1 つだけ：移し替えの間、アドレス変更の確認メールからコードやリンクを読み取ります）。</p>
      {state.mailboxes.length === 0 && <p className="mt-3 text-sm text-neutral-500">まだありません。AI 秘書に「メールアドレスをつなぎたい」と頼むか、「＋ つなぐ」から足してください。</p>}
      <ul className="mt-3 space-y-3">
        {state.mailboxes.map((m) => (
          <li key={m.id} className="rounded-xl bg-neutral-100 p-3 dark:bg-neutral-800/60">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="break-all font-bold">
                  {m.email}
                  {m.retiring && <span className="ml-2 rounded-full bg-amber-200 px-2 py-0.5 text-[10px] font-bold text-amber-900 dark:bg-amber-900 dark:text-amber-100">やめる予定</span>}
                </p>
                <p className={`mt-0.5 text-xs ${m.error && !m.scanning ? "font-semibold text-amber-700 dark:text-amber-300" : "text-neutral-500"}`}>{status(m)}</p>
              </div>
              <button
                type="button"
                className={ghost}
                onClick={() => confirm(`${m.email} とのつながりを切り、このアドレスの記録を消します。`) && void act("disconnect", { mailboxId: m.id })}
              >
                つながりを切る
              </button>
            </div>
            {m.graduation && <GraduationPanel g={m.graduation} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** AI 秘書がしたことの記録 */
function ActivityCard({ state }: { state: AppState }) {
  return (
    <section className={card}>
      <h2 className="text-base font-black">最近の操作</h2>
      <p className="mt-1 text-xs text-neutral-500">AI 秘書とこの画面でしたことの記録です。覚えのない操作があれば、下の「全部切る」で止めてください。</p>
      {state.activity.length === 0 ? (
        <p className="mt-3 text-sm text-neutral-500">まだありません。</p>
      ) : (
        <ul className="mt-3 space-y-2 text-xs">
          {state.activity.slice(0, 30).map((a, i) => (
            <li key={`${a.at}-${i}`} className="flex gap-2">
              <span className="shrink-0 text-neutral-500">{when(a.at)}</span>
              <span className="min-w-0 break-all">
                {a.by && <b className="mr-1">{a.by}：</b>}
                {a.text}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** 設定：決まりで分類できなかったメールを、どこで分類するか */
function SettingsCard({ state, act }: { state: AppState; act: (action: string, body: Record<string, unknown>) => Promise<void> }) {
  const options: [string, string, string][] = [
    ["assistant", "AI 秘書に任せる", "つないだ AI 秘書が、会話の合間に分類します。AI 秘書によって、分け方が少し違うことがあります。"],
    ["server", "このサービスに任せる", "このサービスの AI が、すぐに分類します。どの AI 秘書を使っても、同じ分け方になります。"],
  ];
  return (
    <section className={card}>
      <h2 className="text-base font-black">設定</h2>
      <fieldset className="mt-2 text-sm">
        <legend className="text-xs font-semibold text-neutral-600 dark:text-neutral-300">決まりで分類できなかったメールを、だれが分類するか</legend>
        {options.map(([value, label, help]) => (
          <label key={value} className="mt-2 flex items-start gap-2">
            <input
              type="radio"
              name="classify"
              className="mt-1"
              checked={state.settings.classifyBy === value}
              disabled={value === "server" && !state.setup.llm}
              onChange={() => void act("settings", { classifyBy: value })}
            />
            <span>
              <b>{label}</b>
              <span className="block text-xs text-neutral-500">{value === "server" && !state.setup.llm ? "（いまは使えません）" : help}</span>
            </span>
          </label>
        ))}
      </fieldset>
    </section>
  );
}

const TASK_LABEL: Record<string, string> = { todo: "これから", started: "進めています…", changed: "変えました", needs_user: "あなたの手が必要です", failed: "できませんでした" };

/** AI 秘書と進めている最中の、進み具合 */
function MoveProgress({ move, reload, setError }: { move: NonNullable<AppState["move"]>; reload: () => Promise<void>; setError: (m: string) => void }) {
  const done = move.tasks.filter((t) => t.state === "changed").length;
  const stop = async () => {
    try {
      await api("moveStop", {});
    } catch (e) {
      setError(message(e));
    }
    await reload();
  };
  return (
    <div className={`${card} border-emerald-400 dark:border-emerald-600`}>
      <p className="text-sm font-black">③ AI 秘書と移しています（{done} / {move.tasks.length} 件）</p>
      <p className="mt-1 text-xs text-neutral-500">「{move.assistant}」と進めています ／ 移し先：<b className="break-all">{move.newAccount}</b> ／ あと {move.minutesLeft} 分で自動的に終わります</p>
      <div className="mt-3 rounded-xl bg-emerald-50 p-3 text-xs dark:bg-emerald-950/40">
        <p className="font-black">AI 秘書に、こう話しかけてください</p>
        <code className="mt-1 block rounded bg-white/70 p-2 text-sm dark:bg-black/30">アカウント引っ越しを進めて</code>
      </div>
      <ul className="mt-3 space-y-1 text-xs">
        {move.tasks.map((t) => (
          <li key={t.id} className="rounded-lg bg-neutral-100 p-2 dark:bg-neutral-800/60">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <b className="break-all">{t.domain}</b>
              <span className={t.state === "changed" ? "font-bold text-emerald-700 dark:text-emerald-300" : t.state === "needs_user" || t.state === "failed" ? "font-bold text-amber-700 dark:text-amber-300" : "text-neutral-500"}>
                {TASK_LABEL[t.state] ?? t.state}
              </span>
            </div>
            {t.note && <p className="mt-1 break-all text-neutral-600 dark:text-neutral-300">AI 秘書より：{t.note}</p>}
            {t.state === "changed" && t.arrived && <p className="mt-1 text-emerald-700 dark:text-emerald-300">新しいアドレスに、メールが届き始めました。</p>}
            {t.restricted && t.state !== "changed" && <p className="mt-1 text-neutral-500">確認メールは、ご自身で開いてください（大事なサービスなので、AI 秘書には渡しません）。</p>}
          </li>
        ))}
      </ul>
      <button type="button" className={`${ghost} mt-3`} onClick={() => void stop()}>
        止める
      </button>
    </div>
  );
}


/**
 * つないでいる AI 秘書の一覧・取り消し・全部切る・覚えた要望。鍵でつなぐ方法は、しまっておく
 */
function AgentsPanel({ state, origin, reload, setError }: { state: AppState; origin: string; reload: () => Promise<void>; setError: (m: string) => void }) {
  const [name, setName] = useState("Claude Desktop");
  const [scope, setScope] = useState<string[] | null>(null);
  const [issued, setIssued] = useState<{ token: string; grant: Grant } | null>(null);
  const [busy, setBusy] = useState(false);
  // AI 秘書に教える URL は、サーバーが決めた住所を使う（許可の手続きは、この住所と 1 文字も違わないときだけ通る）
  const url = state.mcpUrl ?? `${origin}/api/mcp/migrate`;

  const create = async () => {
    setBusy(true);
    setError("");
    try {
      setIssued(await api<{ token: string; grant: Grant }>("grantCreate", { name, mailboxIds: scope }));
      await reload();
    } catch (e) {
      setError(message(e));
    }
    setBusy(false);
  };
  const revoke = async (g: Grant) => {
    if (!confirm(g.kind === "oauth" ? `「${g.name}」とのつながりを取り消します。この AI 秘書は、すぐに読めなくなります。` : `「${g.name}」の鍵を取り消します。この鍵を使っている AI 秘書は、すぐに使えなくなります。`)) return;
    try {
      await api("grantRevoke", { id: g.id });
      if (issued?.grant.id === g.id) setIssued(null);
      await reload();
    } catch (e) {
      setError(message(e));
    }
  };
  const toggle = (id: string, on: boolean) => {
    const current = scope ?? state.mailboxes.map((m) => m.id);
    const next = on ? [...new Set([...current, id])] : current.filter((x) => x !== id);
    setScope(next.length === state.mailboxes.length ? null : next);
  };

  return (
    <section className={card}>
      <h2 className="text-base font-black">つないでいる AI 秘書</h2>
      <p className="mt-1 text-xs text-neutral-500">
        Claude などの AI 秘書から、つないだアドレスの台帳と、メールの記録（ヘッダだけ）を読めるようにします。つながりごとに、見せるアドレスを選べます。いつでも取り消せます。
      </p>

      {issued && (
        <div className="mt-3 rounded-xl bg-amber-100 p-3 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-100">
          <p className="font-black">鍵ができました。この画面を閉じると、二度と表示されません。いま控えてください。</p>
          <p className="mt-2 font-semibold">鍵</p>
          <code className="mt-1 block break-all rounded bg-white/70 p-2 dark:bg-black/30">{issued.token}</code>
          <p className="mt-2 font-semibold">つなぎ先（URL）</p>
          <code className="mt-1 block break-all rounded bg-white/70 p-2 dark:bg-black/30">{url}</code>
          <p className="mt-2 font-semibold">Claude Code の場合（端末で 1 回実行）</p>
          <code className="mt-1 block break-all rounded bg-white/70 p-2 dark:bg-black/30">{`claude mcp add --transport http account-migrate ${url} --header "Authorization: Bearer ${issued.token}"`}</code>
          <p className="mt-2 font-semibold">Claude Desktop の場合（設定ファイル claude_desktop_config.json の mcpServers に足す）</p>
          <code className="mt-1 block whitespace-pre-wrap break-all rounded bg-white/70 p-2 dark:bg-black/30">
            {JSON.stringify({ "account-migrate": { command: "npx", args: ["-y", "mcp-remote", url, "--header", "Authorization:${AUTH_HEADER}"], env: { AUTH_HEADER: `Bearer ${issued.token}` } } }, null, 2)}
          </code>
          <p className="mt-2">鍵は、パスワードと同じように扱ってください。人に見せたり、チャットに貼ったりしないでください。</p>
          <button type="button" className={`${ghost} mt-2`} onClick={() => setIssued(null)}>控えたので閉じる</button>
        </div>
      )}

      {state.wishes.length > 0 && (
        <div className="mt-3 rounded-xl bg-neutral-100 p-3 text-xs dark:bg-neutral-800/60">
          <p className="font-black">AI 秘書が覚えている、あなたの要望</p>
          <p className="mt-1 text-neutral-500">会話の中で聞いた要望です。提案は、これに沿って選ばれます。違っていたら、消してください。</p>
          <ul className="mt-2 space-y-1">
            {state.wishes.map((w) => (
              <li key={w.id} className="flex items-start justify-between gap-2">
                <span className="min-w-0 break-all">{w.text}</span>
                <button
                  type="button"
                  className="shrink-0 font-semibold underline"
                  onClick={async () => {
                    try {
                      await api("wishDelete", { id: w.id });
                    } catch (e) {
                      setError(message(e));
                    }
                    await reload();
                  }}
                >
                  消す
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {state.grants.length > 0 && (
        <ul className="mt-3 space-y-2">
          {state.grants.map((g) => (
            <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-neutral-100 p-3 text-xs dark:bg-neutral-800/60">
              <div className="min-w-0">
                <p className="font-bold break-all">
                  {g.name}
                  <span className="ml-2 font-normal text-neutral-500">{g.kind === "oauth" ? `ログインして許可${g.verifiedHost ? `（${g.verifiedHost}）` : "（身元は未確認）"}` : `${g.hint}…`}</span>
                </p>
                <p className="mt-0.5 text-neutral-500">
                  見せるアドレス：{g.mailboxes ? g.mailboxes.join("、") || "（なし）" : "すべて"} ／ 最後に使った日：{g.last_used_at ? day(g.last_used_at) : "まだ"} ／ 直近 24 時間 {g.calls24h} 回
                </p>
              </div>
              <button type="button" className={ghost} onClick={() => void revoke(g)}>取り消す</button>
            </li>
          ))}
        </ul>
      )}

      {state.grants.length > 0 && (
        <button
          type="button"
          className="mt-3 w-full rounded-full border border-rose-300 px-4 py-2.5 text-sm font-bold text-rose-700 dark:border-rose-800 dark:text-rose-300"
          onClick={async () => {
            if (!confirm("AI 秘書とのつながりを、全部切ります。進めている移し替えも止まります。AI 秘書は、すぐに何もできなくなります（あとで、つなぎ直せます）。")) return;
            try {
              await api("disconnectAll", {});
            } catch (e) {
              setError(message(e));
            }
            await reload();
          }}
        >
          困ったとき：AI 秘書とのつながりを、全部切る
        </button>
      )}

      <details className="mt-3 space-y-2 text-xs">
        <summary className="cursor-pointer font-semibold text-neutral-600 dark:text-neutral-300">鍵でつなぐ（許可の画面を出せない AI 秘書や、自分で設定を書く人向け）</summary>
        <label className="block font-semibold">
          鍵の名前（どの AI 秘書に渡すか）
          <input className={`${input} mt-1`} value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
        </label>
        {state.mailboxes.length > 0 && (
          <fieldset>
            <legend className="font-semibold">見せるアドレス</legend>
            {state.mailboxes.map((m) => (
              <label key={m.id} className="mt-1 flex items-center gap-2">
                <input type="checkbox" checked={!scope || scope.includes(m.id)} onChange={(e) => toggle(m.id, e.target.checked)} />
                <span className="break-all">{m.email}</span>
              </label>
            ))}
          </fieldset>
        )}
        <button type="button" className={primary} disabled={busy || (scope !== null && scope.length === 0)} onClick={() => void create()}>
          鍵を作る
        </button>
      </details>
    </section>
  );
}
