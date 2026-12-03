import { createHash, randomBytes } from "node:crypto";
import { guardApi, safeEqual } from "@/lib/access/locks";
import { createSession, currentUser, finishLogin, loginUrl, sessionCookie } from "@/lib/migrate/auth";
import { UserError } from "@/lib/migrate/db";
import { authUrl, finishConnect, googleConfigured } from "@/lib/migrate/gmail";
import { after } from "next/server";
import { logActivity } from "@/lib/migrate/activity";
import { kick, selfOrigin, startFirstScan } from "@/lib/migrate/scan";
import { REQUEST_ID } from "@/lib/migrate/oauth";

/**
 * ログインや Gmail の許可のあとに戻す画面。AI 秘書から渡されたリンクで来た人を、もとのページへ戻す。
 * 受け取るのは、決まった形の記号だけ（自由な URL は受け取らない。よそのサイトへ飛ばさせない）
 */
const CONTINUATION = /^(?:authorize|approve):[A-Za-z0-9_-]{43}$|^add:(?:gmail|other)?$/;
function continuationPath(cont: string, result: string): string | null {
  if (!CONTINUATION.test(cont)) return null;
  const [kind, value] = cont.split(":");
  if (kind === "add") return `/migrate/add?${new URLSearchParams({ ...(value ? { type: value } : {}), result })}`;
  return `/migrate/${kind}?${new URLSearchParams({ req: value, result })}`;
}
/** 始めた手続きに付いてきた戻り先（?req= は、AI 秘書をつなぐ許可の画面。?then= は、それ以外） */
function continuationOf(url: URL): string {
  const req = url.searchParams.get("req") ?? "";
  if (REQUEST_ID.test(req)) return `authorize:${req}`;
  const then = url.searchParams.get("then") ?? "";
  return CONTINUATION.test(then) ? then : "";
}

/**
 * Google とのやり取りの入口。
 * - /api/migrate/oauth/login    … 「Google でログイン」。受け取るのは「誰か」だけ。
 *                                  AI 秘書をつなぐ許可の画面から来たとき（?req=申し込みの番号）は、ログインのあと、その画面へ戻す
 * - /api/migrate/oauth/connect  … メールボックスをつなぐ（ログイン済みの利用者だけ）。Gmail を読む許可を受け取る
 * - /api/migrate/oauth/callback … どちらも、Google からここへ戻ってくる（戻り先の登録が 1 つで済む）
 * 始めた手続きの種類・合言葉・（つなぐときは）始めた利用者を、短い間だけ Cookie に入れておき、戻ってきたときに照らし合わせる。
 * 画面へ戻すときに渡すのは、結果の記号だけ（自由な文は URL に載せない。にせの文を画面に出させないため）
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const COOKIE = "__Host-mg_oauth";
const flowCookie = (value: string, maxAge: number) => `${COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
const random = () => randomBytes(24).toString("base64url");
/** 手続きを始めた利用者の印（番号そのものは Cookie に入れない） */
const userMark = (userId: string, state: string) => createHash("sha256").update(`${userId}|${state}`).digest("base64url");

export async function GET(request: Request, { params }: { params: Promise<{ step: string }> }) {
  const { step } = await params;
  const denied = await guardApi(request, `/api/migrate/oauth/${step}`);
  if (denied) return denied;
  const url = new URL(request.url);
  // 戻す先は、このサイトの決まった 2 つの画面だけ（req は形を確かめた番号。自由な URL は受け取らない）
  const back = (result: string, cookies: string[] = [], cont = "") => {
    const to = continuationPath(cont, result) ?? `/migrate?${new URLSearchParams({ result })}`;
    const headers = new Headers({ location: `${url.origin}${to}`, "cache-control": "no-store" });
    for (const c of [flowCookie("", 0), ...cookies]) headers.append("set-cookie", c);
    return new Response(null, { status: 303, headers });
  };
  const start = (location: string, flow: string) =>
    new Response(null, { status: 303, headers: { location, "set-cookie": flowCookie(flow, 600), "cache-control": "no-store" } });

  if (step !== "login" && step !== "connect" && step !== "callback") return Response.json({ error: "その操作はありません" }, { status: 404 });
  if (!googleConfigured()) return back("not-configured");

  try {
    if (step === "login") {
      const state = random();
      const nonce = random();
      const cont = continuationOf(url);
      return start(loginUrl(url.origin, state, nonce), `login.${state}.${nonce}${cont ? `.${cont}` : ""}`);
    }

    if (step === "connect") {
      const user = await currentUser(request);
      const cont = continuationOf(url);
      if (!user) return back("login-required", [], cont);
      const state = random();
      return start(authUrl(url.origin, state), `gmail.${state}.${userMark(user.id, state)}${cont ? `.${cont}` : ""}`);
    }

    // callback
    const [kind, saved, extra, req = ""] = (new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(request.headers.get("cookie") ?? "")?.[1] ?? "").split(".");
    const state = url.searchParams.get("state") ?? "";
    if (!state || !saved || !safeEqual(state, saved)) return back("bad-state");
    // 戻り先（ログイン・Gmail の許可のあとに、もとのページへ戻す）
    const authReq = CONTINUATION.test(req) ? req : "";
    if (url.searchParams.get("error")) return back("denied", [], authReq);
    const code = url.searchParams.get("code");
    if (!code) return back("denied", [], authReq);

    if (kind === "login" && extra) {
      const user = await finishLogin(code, url.origin, extra);
      return back("login", [sessionCookie(await createSession(user.id))], authReq);
    }
    if (kind === "gmail" && extra) {
      // つなぐ先は、手続きを始めた利用者。途中でログインが切れたり、別の人に替わっていたら、つながない
      const user = await currentUser(request);
      if (!user || !safeEqual(extra, userMark(user.id, state))) return back("login-changed", [], authReq);
      const { email } = await finishConnect(user.id, code, url.origin);
      // つないだら、すぐに調べ始める（AI 秘書から来た人は、画面で「調べる」を押さない）
      await startFirstScan(user.id, email);
      await logActivity(user.id, null, `${email} をつなぎました（調べ始めます）`);
      const origin = selfOrigin(request);
      after(() => kick(origin).catch(() => {}));
      return back("connected", [], authReq);
    }
    return back("bad-state");
  } catch (err) {
    // 利用者に見せてよい理由（UserError）は、記号に直して渡す。それ以外は中身を見せない
    console.error(`[migrate] oauth ${step}`, err);
    const known = ["too-many", "scope", "unverified", "no-token-key"];
    const cont = continuationOf(url) || (new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(request.headers.get("cookie") ?? "")?.[1] ?? "").split(".")[3] || "";
    return back(err instanceof UserError && known.includes(err.code) ? err.code : "failed", [], cont);
  }
}
