import "server-only";
import { safeFetch, thumbsLog } from "./safeFetch";

/**
 * Smash（fromsmash.com）の共有リンク https://fromsmash.com/記号 の中のファイルを、公開の窓口からもらう。
 *
 * 共有ページは JavaScript で中身を出すので、ページを読んでもファイルは見えない。
 * Smash の公式ライブラリ（@smash-sdk）と同じ手順で、窓口に直接聞く：
 *   1. 名前のないアカウントを作り、合言葉（トークン）をもらう … POST https://iam.<地域>.fromsmash.co/account
 *   2. 共有リンクの行き先（送ったものの番号と地域）を聞く … GET https://link.fromsmash.co/target/<fromsmash.com/記号>
 *   3. 中のファイルの一覧を聞く … GET https://transfer.<地域>.fromsmash.co/transfer/<番号>/files/preview
 *      ファイルごとに download（ファイルそのもの）・preview（見る用）・thumbnail（サムネイル）の URL が付いてくる
 * パスワード付きの共有は読めない。もらう URL には期限がある（期限が過ぎたら、共有リンクから読み直す）
 */

export interface SmashFile {
  src: string;
  thumb?: string;
  name: string;
  kind: "video" | "image";
  size?: number;
}

const VIDEO_EXT = /^(?:mp4|m4v|mov|webm|mkv|avi|wmv|flv|ts|mpg|mpeg|3gp|ogv)$/i;
const IMAGE_EXT = /^(?:jpe?g|png|gif|webp|avif|heic|bmp)$/i;
/** 地域の名前の形（窓口の住所に入れるので、決まった形のものだけ使う） */
const REGION_RE = /^[a-z]{2}-[a-z]+-\d$/;

let token: { value: string; until: number } | null = null;

/** 名前のないアカウントの合言葉（同じサーバーが動いている間は使い回す） */
async function anonymousToken(signal: AbortSignal): Promise<string | null> {
  if (token && token.until > Date.now() + 60_000) return token.value;
  const { res } = await safeFetch("https://iam.eu-west-3.fromsmash.co/account?version=07-2020", {
    method: "POST",
    body: "{}",
    signal,
    timeoutMs: 10000,
    headers: { "content-type": "application/json", accept: "application/json" },
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    thumbsLog(`Smash：合言葉をもらえませんでした（HTTP ${res.status}）`);
    return null;
  }
  const json = (await res.json().catch(() => null)) as { account?: { token?: { token?: unknown; expiration?: unknown } } } | null;
  const value = json?.account?.token?.token;
  if (typeof value !== "string" || value.length > 4000) return null;
  const exp = Date.parse(String(json?.account?.token?.expiration ?? ""));
  token = { value, until: Number.isFinite(exp) ? exp : Date.now() + 30 * 60_000 };
  return value;
}

async function getJson(url: string, auth: string, signal: AbortSignal): Promise<Record<string, unknown> | null> {
  const { res } = await safeFetch(url, { signal, timeoutMs: 10000, headers: { authorization: `Bearer ${auth}`, accept: "application/json" } });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    thumbsLog(`Smash：HTTP ${res.status} ${url.replace(/^https:\/\//, "").slice(0, 80)}`);
    if (res.status === 401 || res.status === 403) token = null;
    return null;
  }
  return (await res.json().catch(() => null)) as Record<string, unknown> | null;
}

/** Smash の共有リンクか（fromsmash.com/記号） */
export function smashTargetId(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (!/^(?:www\.)?fromsmash\.com$/i.test(u.hostname)) return null;
    const m = /^\/([\w~-]{6,40})\/?$/.exec(u.pathname);
    return m ? `fromsmash.com/${m[1]}` : null;
  } catch {
    return null;
  }
}

export async function smashFiles(raw: string, signal: AbortSignal): Promise<{ files: SmashFile[]; title?: string } | null> {
  const targetId = smashTargetId(raw);
  if (!targetId) return null;
  const auth = await anonymousToken(signal);
  if (!auth) return null;
  const link = await getJson(`https://link.fromsmash.co/target/${encodeURIComponent(targetId)}?version=10-2019`, auth, signal);
  const target = link?.target as { target?: unknown; region?: unknown } | undefined;
  const transferId = typeof target?.target === "string" && /^[\w-]{4,80}$/.test(target.target) ? target.target : null;
  const region = typeof target?.region === "string" && REGION_RE.test(target.region) ? target.region : null;
  if (!transferId || !region) return null;
  const base = `https://transfer.${region}.fromsmash.co/transfer/${encodeURIComponent(transferId)}`;
  const preview = await getJson(`${base}/preview?version=10-2019`, auth, signal);
  const title = typeof (preview?.transfer as { title?: unknown } | undefined)?.title === "string" ? String((preview!.transfer as { title: string }).title).slice(0, 120) : undefined;
  const files: SmashFile[] = [];
  let start: string | undefined;
  for (let page = 0; page < 5 && files.length < 500; page++) {
    const list = await getJson(`${base}/files/preview?version=10-2019&limit=100${start ? `&start=${encodeURIComponent(start)}` : ""}`, auth, signal);
    const got = Array.isArray(list?.files) ? (list!.files as Record<string, unknown>[]) : [];
    for (const f of got) {
      const ext = typeof f.ext === "string" ? f.ext.replace(/^\./, "") : "";
      const kind = VIDEO_EXT.test(ext) ? "video" : IMAGE_EXT.test(ext) ? "image" : null;
      const src = typeof f.download === "string" && /^https:\/\//.test(f.download) ? f.download : null;
      if (!kind || !src) continue;
      const thumb = typeof f.thumbnail === "string" && /^https:\/\//.test(f.thumbnail) ? f.thumbnail : undefined;
      files.push({
        src,
        thumb,
        name: typeof f.name === "string" ? f.name.slice(0, 120) : "",
        kind,
        size: typeof f.size === "number" && f.size > 0 ? f.size : undefined,
      });
    }
    start = typeof list?.next === "string" && list.next ? list.next : undefined;
    if (!start) break;
  }
  thumbsLog(`Smash：${targetId} の中に ${files.length} 件（画像・動画）`);
  return { files, title };
}
