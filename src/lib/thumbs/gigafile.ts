import "server-only";
import { shareService } from "./filehost";
import { CookieJar, safeFetch, thumbsLog } from "./safeFetch";

/**
 * ギガファイル便のファイル（download.php?file=番号）は、共有ページを開いたときにもらう Cookie がないと渡してもらえない。
 * その Cookie は、しばらく使わないと期限が切れる（PHP の決まりでは 24 分ほど）。
 * そこで、ファイルが読めなかったときは共有ページを開き直して Cookie をもらい直し、もう一度読む。
 * もらい直した Cookie は、同じサーバーが動いている間しばらく使い回す（同じ動画の続きを読むたびに開き直さないように）。
 */

/** 共有ページ → もらった Cookie（[ドメイン, "名前=値; …"]）と、もらった時刻 */
const primed = new Map<string, { cookies: [string, string][]; at: number }>();
const KEEP_MS = 10 * 60_000;

/** ギガファイル便のファイルの URL か */
export function isGigafileFile(url: string): boolean {
  return shareService(url) === "ギガファイル便" && /\/download\.php\?/.test(url);
}

/** そのファイルの共有ページ（見つけたページがギガファイル便の共有ページならそれ、なければファイルの番号から作る） */
export function gigafilePageFor(target: string, ref?: string): string | null {
  try {
    const t = new URL(target);
    if (ref) {
      const r = new URL(ref);
      if (r.hostname === t.hostname && /^\/\d{4}-[0-9a-z]{10,}$/i.test(r.pathname)) return r.toString();
    }
    const id = t.searchParams.get("file");
    return id && /^\d{4}-[0-9a-z]{10,}$/i.test(id) ? `${t.origin}/${id}` : null;
  } catch {
    return null;
  }
}

/** もらった Cookie を jar に入れる。一覧に覚えていた古い同じ名前の Cookie は先に忘れる（両方送ると古い方が使われる） */
function apply(jar: CookieJar, cookies: [string, string][], host: string) {
  for (const [domain, line] of cookies) {
    for (const part of line.split("; ")) {
      const i = part.indexOf("=");
      if (i <= 0) continue;
      jar.forget(host, part.slice(0, i));
      jar.put(domain, part.slice(0, i), part.slice(i + 1));
    }
  }
}

/**
 * 共有ページを開いて、ファイルを読むための Cookie を jar に入れる。
 * fresh なら、覚えている Cookie を使わずに開き直す（覚えている Cookie で断られたとき）。入れられたら true
 */
export async function primeGigafile(target: string, ref: string | undefined, jar: CookieJar, signal: AbortSignal, fresh = false): Promise<boolean> {
  const page = gigafilePageFor(target, ref);
  if (!page) return false;
  const host = new URL(page).hostname;
  const known = primed.get(page);
  if (known && !fresh && Date.now() - known.at < KEEP_MS) {
    apply(jar, known.cookies, host);
    return true;
  }
  try {
    const tmp = new CookieJar();
    const { res } = await safeFetch(page, { jar: tmp, signal, timeoutMs: 8000 });
    await res.body?.cancel().catch(() => {});
    const cookies = tmp.toJSON().filter(([domain]) => /(?:^|\.)gigafile\.nu$/.test(domain));
    if (!cookies.length) {
      thumbsLog(`ギガファイル便：共有ページから Cookie をもらえませんでした（HTTP ${res.status}）`);
      return false;
    }
    primed.set(page, { cookies, at: Date.now() });
    if (primed.size > 500) primed.delete(primed.keys().next().value!);
    apply(jar, cookies, host);
    return true;
  } catch {
    return false;
  }
}
