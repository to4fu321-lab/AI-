import { randomBytes } from "node:crypto";
import { after } from "next/server";
import { guardApi } from "@/lib/access/locks";
import { currentUser, deleteAccount, destroySession, sessionCookie, type User } from "@/lib/migrate/auth";
import { UserError, uuid } from "@/lib/migrate/db";
import { disconnect, googleConfigured, tokenKeyConfigured } from "@/lib/migrate/gmail";
import { createGrant, listGrants, revokeGrant } from "@/lib/migrate/grants";
import { connectImapAccount } from "@/lib/migrate/imapAccount";
import { loadLedger, setRetiring, updateService } from "@/lib/migrate/ledger";
import { listActivity, logActivity } from "@/lib/migrate/activity";
import { decideMoveRequest, loadMove, moveRequestInfo, stopMove } from "@/lib/migrate/move";
import { getSettings, setClassifyBy } from "@/lib/migrate/settings";
import { authorizationInfo, decideAuthorization, resourceUrl } from "@/lib/migrate/oauth";
import { hasLlm } from "@/lib/migrate/llm";
import { kick, requestScan, resetScan, runScan, selfOrigin, startFirstScan, stopScan } from "@/lib/migrate/scan";
import type { AppState } from "@/lib/migrate/types";
import { skipUnused, stopAds } from "@/lib/migrate/unsubscribe";
import { listWishes, removeWish } from "@/lib/migrate/wishes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// 「調べる」は返事をすぐ返し、そのあと裏で（after）時間のかぎり進める。区切れたら次の回へ引き継ぐ
export const maxDuration = 300;
const SCAN_BUDGET_MS = 240_000;

type Body = Record<string, unknown>;

/**
 * ログインした利用者の操作。どの操作も、利用者（user）を受け取り、その人のデータだけを読み書きする。
 * 番号（id）を指定する操作は、必ず「その番号が、この利用者のものか」を問い合わせの条件に入れる（lib の側で行う）
 */
const ACTIONS: Record<string, (user: User, b: Body, request: Request) => Promise<unknown>> = {
  /** メールを調べ始める（返事はすぐ返す。進めるのはサーバーなので、画面を閉じても続く） */
  async scan(user, b, request) {
    const id = uuid(b.mailboxId);
    const deadline = Date.now() + SCAN_BUDGET_MS;
    const origin = selfOrigin(request);
    await requestScan(user.id, id);
    after(async () => {
      // 時間で区切れたら、続きを進める回を起こす
      if ((await runScan(id, deadline)) === "more") await kick(origin);
    });
    return { ok: true };
  },

  /** 調べるのを止める */
  async stop(user, b) {
    await stopScan(user.id, uuid(b.mailboxId));
    return { ok: true };
  },

  /** 数え直すために、調べた結果を空にする */
  async reset(user, b) {
    await resetScan(user.id, uuid(b.mailboxId));
    return { ok: true };
  },

  /** つながりを切る */
  async disconnect(user, b) {
    await disconnect(user.id, uuid(b.mailboxId));
    return { ok: true };
  },

  /** Gmail 以外のメール（Yahoo!メール・OCN など）を、アドレスとパスワードでつなぐ */
  async imapConnect(user, b, request) {
    const r = await connectImapAccount(user.id, { email: b.email, password: b.password, host: b.host, login: b.login });
    // つないだら、すぐに調べ始める
    await startFirstScan(user.id, r.email);
    await logActivity(user.id, null, `${r.email} をつなぎました（調べ始めます）`);
    const origin = selfOrigin(request);
    after(() => kick(origin).catch(() => {}));
    return r;
  },

  /** 「このアドレスをやめたい」の印を付ける・外す */
  async retire(user, b) {
    await setRetiring(user.id, b.mailboxId, b.retiring);
    return { ok: true };
  },

  /** AI 秘書とつなぐ鍵を作る（鍵は、この返事でしか見られない） */
  async grantCreate(user, b) {
    return createGrant(user.id, b.name, b.mailboxIds === null || b.mailboxIds === undefined ? null : b.mailboxIds);
  },

  /** AI 秘書とつなぐ鍵を取り消す */
  async grantRevoke(user, b) {
    await revokeGrant(user.id, b.id);
    await logActivity(user.id, null, "AI 秘書とのつながりを 1 つ切りました");
    return { ok: true };
  },

  /** AI 秘書をつなぐ許可の画面に出す、申し込みの中身 */
  async authorizeInfo(_user, b) {
    return authorizationInfo(b.req);
  },

  /** AI 秘書をつなぐ許可の答え（許可する・しない）。返すのは、AI 秘書の戻り先の URL */
  async authorizeDecide(user, b, request) {
    const origin = selfOrigin(request);
    if (!origin) throw new UserError("サーバーの設定が済んでいません");
    return { redirect: await decideAuthorization(user.id, b.req, b.approve, b.mailboxIds, origin) };
  },

  /** 移し替えの承認の画面に出す、申し込みの中身 */
  async moveRequestInfo(user, b) {
    return moveRequestInfo(user.id, b.req);
  },

  /** 移し替えの申し込みへの答え（承認する・しない）。始められるのは、ここからだけ */
  async moveDecide(user, b) {
    return { move: await decideMoveRequest(user.id, b.req, b.approve) };
  },

  /** 分類の場所の切り替え（このサービス／AI 秘書） */
  async settings(user, b) {
    if (b.classifyBy === undefined) return getSettings(user.id);
    const r = await setClassifyBy(user.id, b.classifyBy);
    await logActivity(user.id, null, `分類の場所を「${r.classifyBy === "server" ? "このサービス" : "AI 秘書"}」にしました`);
    return r;
  },

  /** AI 秘書とのつながりを、全部切る（困ったときの止め方。進めている移し替えも止める） */
  async disconnectAll(user) {
    const grants = await listGrants(user.id);
    for (const g of grants) await revokeGrant(user.id, g.id).catch(() => {});
    await stopMove(user.id);
    await logActivity(user.id, null, `AI 秘書とのつながりを、全部切りました（${grants.length} 件）`);
    return { revoked: grants.length };
  },

  /** 移し替えを止める */
  async moveStop(user) {
    await stopMove(user.id);
    return { ok: true };
  },

  /** AI 秘書が覚えた要望を、消す */
  async wishDelete(user, b) {
    await removeWish(user.id, b.id);
    return { ok: true };
  },

  /** 広告だけのサービスの配信を、まとめて止める */
  async stopAds(user, b) {
    return stopAds(user.id, b.except);
  },

  /** 使っていないサービスを、まとめて「移さない」にする */
  async skipUnused(user, b) {
    return skipUnused(user.id, b.except);
  },

  /** 仕分け・開くページ・メモを変える */
  async update(user, b) {
    await updateService(user.id, b.id, { status: b.status, login_url: b.login_url, note: b.note });
    return { ok: true };
  },
};

const json = (body: unknown, status = 200, cookies: string[] = []) => {
  const headers = new Headers({ "content-type": "application/json", "cache-control": "no-store" });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(JSON.stringify(body), { status, headers });
};

/**
 * この画面からの操作か（ほかのサイトのページが、利用者のブラウザを使って操作させるのを断る）。
 * ブラウザは、POST には Origin を必ず付ける。Origin が無い・違う呼び出しは通さない。
 * 本文は JSON だけ受け付ける（ほかのサイトのフォームからは、JSON を送れない）
 */
function sameSite(request: Request): boolean {
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return false;
  if (!origin) return site === "same-origin";
  try {
    return new URL(origin).host === (request.headers.get("host") ?? new URL(request.url).host);
  } catch {
    return false;
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  const denied = await guardApi(request, `/api/migrate/${action}`);
  if (denied) return denied;
  if (!sameSite(request)) return json({ error: "このサイトの画面から操作してください" }, 403);
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return json({ error: "このサイトの画面から操作してください" }, 415);

  try {
    // 鍵が設定されているかどうかは、ログインした人にだけ教える（知らない人には、設定の様子を見せない）
    const setup = { db: true, google: googleConfigured(), tokenKey: true, llm: true };
    let user: User | null;
    try {
      user = await currentUser(request);
    } catch (e) {
      // データベースの設定がまだのときも画面は開けるようにして、何が足りないかを見せる
      if (action === "state" && e instanceof UserError) return json({ setup: { ...setup, db: false }, user: null, mailboxes: [], services: [], grants: [], move: null, wishes: [], activity: [], settings: { classifyBy: "assistant" }, mcpUrl: null } satisfies AppState);
      throw e;
    }

    /** 画面に出すもの一式（ログインしていなければ、空で返す） */
    if (action === "state") {
      if (!user) return json({ setup, user: null, mailboxes: [], services: [], grants: [], move: null, wishes: [], activity: [], settings: { classifyBy: "assistant" }, mcpUrl: null } satisfies AppState);
      return json({ setup: { ...setup, tokenKey: tokenKeyConfigured(), llm: hasLlm() }, user: { email: user.email, name: user.name }, ...(await loadLedger(user.id)), grants: await listGrants(user.id), move: await loadMove(user.id), wishes: await listWishes(user.id), activity: await listActivity(user.id), settings: await getSettings(user.id), mcpUrl: ((o) => (o ? resourceUrl(o) : null))(selfOrigin(request)) } satisfies AppState);
    }

    if (action === "logout") {
      await destroySession(request);
      return json({ ok: true }, 200, [sessionCookie("")]);
    }

    if (!user) return json({ error: "ログインが必要です" }, 401);

    /** アカウントの削除（つないだメールの許可を取り消し、この利用者のデータをすべて消す） */
    if (action === "deleteAccount") {
      await deleteAccount(user.id);
      return json({ ok: true }, 200, [sessionCookie("")]);
    }

    const run = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : null;
    if (!run) return json({ error: "その操作はありません" }, 404);
    const body = (await request.json().catch(() => ({}))) as Body;
    return json(await run(user, body, request));
  } catch (e) {
    if (e instanceof UserError) return json({ error: e.message }, 400);
    // 内部のエラーの文は、利用者には見せない（データベースや通信の中身が漏れないように）。照らし合わせ用の番号だけ返す
    const ref = randomBytes(4).toString("hex");
    console.error(`[migrate] ${action} ref=${ref}`, e);
    return json({ error: `うまくいきませんでした（問い合わせ番号 ${ref}）` }, 500);
  }
}
