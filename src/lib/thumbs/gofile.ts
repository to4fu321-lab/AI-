import "server-only";
import { getSession, dropSession } from "./browserSession";
import { db } from "./db";
import { BAD_TOKEN_MS, badTokens, markBad, tokenTag } from "./gofileTokens";
import { thumbsLog } from "./safeFetch";

/**
 * Gofile（gofile.io/d/ID）の共有フォルダから、ファイルの一覧と直リンクをもらう。
 *
 * Gofile のフォルダの中身を聞く窓口（api.gofile.io/contents）は、
 *   - アカウントの合言葉（ゲストでもよい）
 *   - Gofile のサイト自身のスクリプト（wt.obf.js）が毎回計算する「サイト用の合言葉」
 * の両方がないと答えない。サイト用の合言葉の作り方は定期的に入れ替えられ、
 * 古い作り方で聞くと、聞いた側の接続元がその場で止められる（しばらく何を聞いても 429・401 になる）。
 *
 * そのため、合言葉をこちらで計算することはしない。本物のブラウザで Gofile のページを 1 枚開いたままにして、
 * そのページの中で Gofile 自身のスクリプトに合言葉を作らせ、ページの中から窓口に聞く（Gofile のサイトと同じ動き）。
 * 聞く間隔は 1 秒以上あける。止められたとわかったら、しばらく聞くのをやめる。
 * もらった合言葉は MediaItem.cookie で、確認・再生・保存まで持ち回る。
 */

export function gofileId(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (!/(?:^|\.)gofile\.io$/i.test(u.hostname)) return null;
    return /^\/d\/([\w-]{4,})/.exec(u.pathname)?.[1] ?? null;
  } catch {
    return null;
  }
}

export interface GofileFile {
  src: string;
  name: string;
  kind: "image" | "video";
  thumb?: string;
  /** ファイルを読むときに送る Cookie（"gofile.io|accountToken=…"） */
  cookie: string;
  pageUrl: string;
  /** Gofile が数えているダウンロード回数（返事に入っていれば） */
  downloads?: number;
  /** Gofile に上がった時刻（ミリ秒。返事に入っていれば） */
  uploadedAt?: number;
  /** ファイルの大きさ（バイト。返事に入っていれば） */
  size?: number;
}

/**
 * 返事の中の回数。Gofile の返事の項目名は公開の説明書きで確かめられなかったので、ありそうな名前を順に見る
 * （ダウンロード回数がなければ、再生・アクセスの回数でもよい）
 */
const COUNT_KEYS = ["downloadCount", "downloads", "totalDownloadCount", "playCount", "views", "viewCount"];
function countOf(c: Record<string, unknown>): number | undefined {
  for (const k of COUNT_KEYS) {
    const v = typeof c[k] === "string" ? Number(c[k]) : c[k];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) return Math.round(v);
  }
  return undefined;
}
/** 作成時刻（秒でもミリ秒でも） */
function timeOf(v: unknown): number | undefined {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return undefined;
  return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
}

export type GofileResult = {
  files: GofileFile[];
  error?: string;
  /** 何が起きたかの記録（API の返事・ブラウザで見えたもの）。読めなかったときに画面へ出し、原因をつきとめる手がかりにする */
  detail?: string;
  /** パスワード付きのフォルダだった（wrong：渡したパスワードが違った） */
  locked?: "need" | "wrong";
  /**
   * 時間内に読み切れず、続きのページが残っている（files はこの回に新しく読んだ分だけ）。
   * 読んだところまでは覚えてあるので、もう一度呼ぶと続きのページから読む
   */
  more?: boolean;
};

const VIDEO_NAME_RE = /\.(?:mp4|m4v|mov|webm|mkv|avi|wmv|flv|ts|3gp|mpg|mpeg|ogv)$/i;
const IMAGE_NAME_RE = /\.(?:jpe?g|png|gif|webp|avif|heic|bmp)$/i;

/** フォルダの中身の返事から、画像・動画のファイルと、中のフォルダを取り出す */
function parseContents(json: Record<string, unknown>, rootId: string, cookie: string): { files: GofileFile[]; nested: string[] } {
  const data = (json.data ?? {}) as Record<string, unknown>;
  const children = (data.children ?? data.contents ?? {}) as Record<string, Record<string, unknown>>;
  const files: GofileFile[] = [];
  const nested: string[] = [];
  // フォルダではなくファイル 1 つの共有リンクのときは、data 自体がファイル
  const entries = data.type === "file" ? [data] : Object.values(children);
  for (const c of entries) {
    if (!c || typeof c !== "object") continue;
    if (c.type === "folder" && typeof c.id === "string") {
      nested.push(c.id);
      continue;
    }
    const link = typeof c.link === "string" ? c.link : typeof c.directLink === "string" ? c.directLink : undefined;
    const name = typeof c.name === "string" ? c.name : "";
    const mime = typeof c.mimetype === "string" ? c.mimetype : "";
    if (!link || !/^https:\/\//.test(link)) continue;
    const kind = mime.startsWith("video/") || VIDEO_NAME_RE.test(name) ? "video" : mime.startsWith("image/") || IMAGE_NAME_RE.test(name) ? "image" : null;
    if (!kind) continue;
    files.push({
      src: link,
      name,
      kind,
      thumb: typeof c.thumbnail === "string" && /^https:\/\//.test(c.thumbnail) ? c.thumbnail : undefined,
      cookie,
      pageUrl: `https://gofile.io/d/${rootId}`,
      downloads: countOf(c),
      uploadedAt: timeOf(c.createTime),
      ...(typeof c.size === "number" && c.size > 0 ? { size: c.size } : {}),
    });
  }
  return { files, nested };
}


/** Gofile に止められた（聞きすぎ・接続元の制限）ときに、次に聞いてよい時刻 */
let blockedUntil = 0;
let blockedWhy = "";
/** 止められている理由が「人間かどうかの確認」か（聞きすぎの制限とは、伝える言葉を分ける） */
let blockedByChallenge = false;
/** 前に聞いた時刻（間隔をあけるため） */
let lastAsk = 0;
/** 順番に 1 件ずつ聞くための列 */
let chain: Promise<unknown> = Promise.resolve();
/** ゲストの合言葉（同じサーバーが動いている間、1 時間使い回す） */
let guest: { token: string; at: number } | null = null;

/** 続けて止められた回数を、もう戻したか（同じサーバーで何度も書かないため） */
let unblockedSaved = false;

// --- 複数のサーバーで分け合う状態（データベースに置く） ---
// 自動巡回（アメリカのサーバー）と画面からの取得（日本のサーバー）は別々のサーバーで動くので、
// 「止められた」「前に聞いた時刻」「ゲストの合言葉」「使えないトークン」をサーバーの中だけで覚えていると、
// 片方が止められても、もう片方が聞き続けて、止められる時間が延びてしまう。データベースで共有する

async function shared<T>(key: string): Promise<T | null> {
  const pool = await db().catch(() => null);
  if (!pool) return null;
  const r = await pool.query<{ value: T }>("select value from thumbs_patrol_meta where key = $1", [key]).catch(() => null);
  return r?.rows[0]?.value ?? null;
}

async function setShared(key: string, value: unknown): Promise<void> {
  const pool = await db().catch(() => null);
  await pool
    ?.query("insert into thumbs_patrol_meta (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value", [key, JSON.stringify(value)])
    .catch(() => {});
}

/**
 * 止められたことを、すべてのサーバーに知らせる。
 * 続けて止められるたびに待つ時間を倍にする（15 分 → 30 分 → 1 時間 → 2 時間 → 最大 4 時間）。うまく読めたら元に戻す
 */
async function block(ms: number, why: string, challenge: boolean) {
  const prev = await shared<{ until: number; count?: number }>("gofileBlock");
  // 前に止められてから 6 時間以内なら「続けて止められた」
  unblockedSaved = false;
  const count = prev?.count && prev.until > Date.now() - 6 * 60 * 60 * 1000 ? prev.count + 1 : 1;
  const wait = challenge ? ms : Math.min(ms * 2 ** (count - 1), 4 * 60 * 60 * 1000);
  blockedUntil = Math.max(blockedUntil, Date.now() + wait);
  blockedWhy = count > 1 ? `${why}・${count} 回続けて` : why;
  blockedByChallenge = challenge;
  await setShared("gofileBlock", { until: blockedUntil, why: blockedWhy, challenge, count });
  thumbsLog(`gofile blocked ${Math.round(wait / 60000)}min (${blockedWhy})`);
}

async function clearBlockCount() {
  if (unblockedSaved) return;
  unblockedSaved = true;
  const prev = await shared<{ until: number; count?: number }>("gofileBlock");
  if (prev?.count) await setShared("gofileBlock", { until: 0, why: "", challenge: false, count: 0 });
}

// --- フォルダの中身の覚え（全サーバー共通） ---
/** 読めたフォルダは 3 日、消されていた・空だったフォルダは 1 日、聞き直さない */
const CACHE_OK_MS = 3 * 24 * 60 * 60 * 1000;
const CACHE_GONE_MS = 24 * 60 * 60 * 1000;
/** これより前の覚えには、ダウンロード回数・上がった時刻が入っていないので使わない（聞き直す） */
const CACHE_SINCE = Date.parse("2026-12-07T00:00:00Z");
/** これより前の覚えで、ファイルの大きさが 1 つも入っていないものは使わない（聞き直して大きさをもらう） */
const SIZE_SINCE = Date.parse("2026-12-08T00:00:00Z");
/** ファイルの大きさが 1 つも入っていない（大きさで並べ替えられるようにする前の覚え） */
const noSize = (files: GofileFile[]) => files.length > 0 && !files.some((f) => f.size !== undefined);

async function cached(code: string): Promise<GofileResult | null> {
  const pool = await db().catch(() => null);
  if (!pool) return null;
  const r = await pool
    .query<{ files: GofileFile[]; error: string | null; age: number; at_ms: number }>("select files, error, extract(epoch from now() - at) * 1000 as age, extract(epoch from at) * 1000 as at_ms from thumbs_gofile_cache where code = $1", [code])
    .catch(() => null);
  const row = r?.rows[0];
  // 読みかけ（続きのページが残っている）の覚えは、読み終えたものとしては使わない（partialOf で続きから読む）
  if (row?.error?.startsWith(PARTIAL)) return null;
  if (!row || Number(row.age) > (row.error ? CACHE_GONE_MS : CACHE_OK_MS)) return null;
  if (!row.error && Number(row.at_ms) < CACHE_SINCE) return null;
  // 前の版は 1 フォルダ 300 個で打ち切っていた。ちょうど 300 個の覚えは途中までなので使わない（聞き直して全部読む）
  if (!row.error && Array.isArray(row.files) && row.files.length === 300) return null;
  if (!row.error && Array.isArray(row.files) && Number(row.at_ms) < SIZE_SINCE && noSize(row.files)) return null;
  // 「パスワード付き」で読めなかった覚え：画面がパスワードの入力欄を出せるように印を付ける（前の版で覚えた古い文も、今の文に直す）
  if (row.error && /パスワード/.test(row.error)) return { files: [], error: describe("error-passwordRequired"), locked: "need" };
  return row.error ? { files: [], error: row.error } : { files: row.files };
}

/** 中のフォルダの覚えの鍵の頭（一番上のフォルダの番号と混ざらないように） */
const SUB = "sub:";

/** 読みかけの印（error の欄に「partial:次のページ:それまでに受け取った数」と書く） */
const PARTIAL = "partial:";
/** 読みかけの覚えを使う時間（これより古ければ最初から読み直す） */
const PARTIAL_MS = 6 * 60 * 60 * 1000;

/** 読みかけのフォルダの、読んだところまで（ファイル・次に聞くページ・それまでに受け取った数） */
async function partialOf(code: string): Promise<{ files: GofileFile[]; nextPage: number; seen: number } | null> {
  const pool = await db().catch(() => null);
  if (!pool) return null;
  const r = await pool
    .query<{ files: GofileFile[]; error: string | null; age: number }>("select files, error, extract(epoch from now() - at) * 1000 as age from thumbs_gofile_cache where code = $1", [code])
    .catch(() => null);
  const row = r?.rows[0];
  if (!row?.error?.startsWith(PARTIAL) || Number(row.age) > PARTIAL_MS || !Array.isArray(row.files)) return null;
  // 大きさの入っていない読みかけ（前の版）は、最初から読み直す（大きさのないものが混ざらないように）
  if (Date.now() < SIZE_SINCE && noSize(row.files)) return null;
  const [nextPage, seen] = row.error.slice(PARTIAL.length).split(":").map(Number);
  if (!(nextPage > 1)) return null;
  return { files: row.files, nextPage, seen: Number.isFinite(seen) ? seen : 0 };
}

/** 中のフォルダを読み残したときの印（「partial:0:0」。partialOf・cached はどちらも使わない） */
const NESTED_PART = `${PARTIAL}0:0`;

/** 中のフォルダを読み残したフォルダで、前の回までに画面へ出したファイル（出し直さないため） */
async function emittedOf(code: string): Promise<Set<string>> {
  const pool = await db().catch(() => null);
  if (!pool) return new Set();
  const r = await pool
    .query<{ files: GofileFile[]; error: string | null; age: number }>("select files, error, extract(epoch from now() - at) * 1000 as age from thumbs_gofile_cache where code = $1", [code])
    .catch(() => null);
  const row = r?.rows[0];
  if (row?.error !== NESTED_PART || Number(row.age) > PARTIAL_MS || !Array.isArray(row.files)) return new Set();
  return new Set(row.files.map((f) => f.src));
}

async function remember(code: string, files: GofileFile[], error?: string) {
  const pool = await db().catch(() => null);
  await pool
    ?.query(
      `insert into thumbs_gofile_cache (code, files, error, at) values ($1, $2, $3, now())
       on conflict (code) do update set files = excluded.files, error = excluded.error, at = now()`,
      [code, JSON.stringify(files), error ?? null],
    )
    .catch(() => {});
  // 古い覚えは消す（たまに）
  if (Math.random() < 0.02) await pool?.query("delete from thumbs_gofile_cache where at < now() - interval '7 days'").catch(() => {});
}

/** ほかのサーバーが止められていないか読む */
async function loadBlock() {
  const b = await shared<{ until: number; why: string; challenge: boolean }>("gofileBlock");
  if (b && b.until > blockedUntil) {
    blockedUntil = b.until;
    blockedWhy = b.why;
    blockedByChallenge = b.challenge;
  }
}

/**
 * すべてのサーバーを合わせて、聞く間隔を GAP_MS 以上あける（データベースで順番の札を取る）。
 * 自分の札の時刻まで待ってから聞く
 */
const GAP_MS = 2500;
async function takeTurn(): Promise<void> {
  const pool = await db().catch(() => null);
  if (!pool) return;
  const r = await pool
    .query<{ at: string }>(
      `insert into thumbs_patrol_meta (key, value) values ('gofilePace', jsonb_build_object('at', $1::bigint))
       on conflict (key) do update set value = jsonb_build_object('at', greatest($1::bigint, (thumbs_patrol_meta.value->>'at')::bigint + $2::bigint))
       returning value->>'at' as at`,
      [Date.now(), GAP_MS],
    )
    .catch(() => null);
  const at = Number(r?.rows[0]?.at ?? 0);
  const wait = at - Date.now();
  if (wait > 0) await sleep(Math.min(wait, 60000));
}


const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ORIGIN = "https://gofile.io";

interface Answer {
  http: number;
  status: string;
  json: Record<string, unknown> | null;
  why?: string;
}

/** ページの中で実行する：Gofile 自身のスクリプトに合言葉を作らせて、フォルダの中身を聞く */
const ASK = async (folder: string, token: string, password: string | null, pageNo: number): Promise<Answer> => {
  try {
    const generate = (globalThis as unknown as { generateWT?: (t: string) => Promise<string> | string }).generateWT;
    if (typeof generate !== "function") return { http: 0, status: "error-noGenerator", json: null };
    const wt = await generate(token);
    const query = new URLSearchParams({ page: String(pageNo), pageSize: "1000", sortField: "name", sortDirection: "1" });
    // パスワード付きのフォルダ：パスワードの SHA-256（16 進）を password に付ける（Gofile のサイトと同じ渡し方）
    if (password) query.set("password", password);
    const res = await fetch(`https://api.gofile.io/contents/${encodeURIComponent(folder)}?${query}`, {
      headers: { Authorization: `Bearer ${token}`, "X-Website-Token": wt, "X-BL": navigator.language || "" },
    });
    const json = await res.json().catch(() => null);
    return { http: res.status, status: (json && typeof json.status === "string" && json.status) || `HTTP ${res.status}`, json };
  } catch (e) {
    return { http: 0, status: "error-network", json: null, why: String(e).slice(0, 120) };
  }
};

/** ページの中で実行する：ゲストのアカウントを作る（Gofile のサイトが初めて開かれたときにするのと同じ） */
const MAKE_GUEST = async (): Promise<{ http: number; status: string; token: string | null }> => {
  try {
    const res = await fetch("https://api.gofile.io/accounts", { method: "POST" });
    const json = await res.json().catch(() => null);
    const token = json?.data?.token;
    return { http: res.status, status: (json && typeof json.status === "string" && json.status) || `HTTP ${res.status}`, token: typeof token === "string" ? token : null };
  } catch {
    return { http: 0, status: "error-network", token: null };
  }
};

/** 断られた理由を、わかる日本語にする */
function describe(status: string): string {
  if (status === "error-passwordRequired") return "パスワード付きの Gofile フォルダです。取得の行の 🔒 からパスワードを入れると読めます";
  if (status === "error-passwordWrong") return "Gofile のフォルダのパスワードが違います。取得の行の 🔒 から入れ直してください";
  if (status === "error-notFound") return "Gofile のフォルダが見つかりません（削除された可能性があります）";
  if (status === "error-notPremium") return "この Gofile フォルダは、有料会員でないと読めない設定です";
  if (status === "error-rateLimit" || status === "HTTP 429" || status === "error-blocked") {
    return "Gofile が、このアプリのサーバーからの問い合わせを一時的に止めています（短い時間に聞きすぎたため）。しばらく（15 分から、続けて止められるたびに長く、最大 4 時間）Gofile には聞かずに待ちます。自動巡回も同じように待ちます";
  }
  if (status === "error-token" || status === "error-wrongToken" || status === "HTTP 401") {
    return "Gofile が合言葉（アカウントトークン）を受け付けませんでした。「🔑 Gofile の設定」のトークンが正しいか確かめてください（空にするとゲストとして読みます）";
  }
  if (status === "error-guest") return "Gofile がゲスト登録を断りました。Gofile の無料アカウントの「Account Token」を「🔑 Gofile の設定」に入れると読めます";
  if (status === "error-challenge") {
    return "Gofile が、このアプリのサーバーに「人間かどうかの確認」を出しているため、サーバーからは一時的に止めています。タイルをタップすると、あなたのブラウザで直接見られます（30 分ほどしたら、もう一度試します）";
  }
  if (status === "error-browser" || status === "error-noGenerator") return "Gofile のページをブラウザで開けませんでした（少し待ってから、もう一度取得してください）";
  if (status === "error-empty") return "この Gofile フォルダに画像・動画はありませんでした";
  if (status === "error-time") return "時間が足りず、Gofile を読めませんでした（「続きから」でもう一度試してください）";
  return `Gofile が答えませんでした（${status}）`;
}

/** 1 件ずつ、間をあけて聞く（このサーバーの中で順番に並び、さらに全サーバー共通の札を取る） */
function paced<T>(run: () => Promise<T>): Promise<T> {
  const job = chain.then(async () => {
    const wait = lastAsk + GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    await takeTurn();
    lastAsk = Date.now();
    return run();
  });
  chain = job.catch(() => {});
  return job;
}

/** 1 つのフォルダ（中のフォルダも合わせて）から読むファイルの数の上限 */
const MAX_FOLDER_FILES = 10000;
/** 1 つのフォルダで、続きのページを聞く回数の上限 */
const MAX_FOLDER_PAGES = 100;
/** 1 回の呼び出しでフォルダを聞き続けてよい時間（残りは読んだところまで覚えて、次の回に続きから読む） */
const MAX_FOLDER_MS = 200 * 1000;

/**
 * 返事に続きのページがあるか。Gofile はファイルの多いフォルダを何ページかに分けて返す。
 * 項目名が確かめられないので、ありそうな印をいくつか見る（どれもなければ、1 ページ分ちょうど返ってきたら続きがあるとみなす）
 */
function hasNextPage(json: Record<string, unknown>, pageNo: number, got: number, seen: number): boolean {
  const data = (json.data ?? {}) as Record<string, unknown>;
  const meta = ((json.metadata ?? data.metadata ?? {}) as Record<string, unknown>) || {};
  if (meta.hasNextPage === true) return true;
  if (meta.hasNextPage === false) return false;
  const pages = Number(meta.totalPages ?? meta.pageCount);
  if (Number.isFinite(pages) && pages > 0) return pageNo < pages;
  const total = Number(meta.totalCount ?? data.childrenCount ?? (Array.isArray(data.childrenIds) ? data.childrenIds.length : NaN));
  if (Number.isFinite(total) && total > 0) return seen < total;
  const size = Number(meta.pageSize);
  return got > 0 && got >= (Number.isFinite(size) && size > 0 ? size : 1000);
}

/** フォルダの中身を聞く（中のフォルダも 2 段まで。ファイルは MAX_FOLDER_FILES 個まで。ページに分かれていれば続きも聞く） */
/**
 * password：パスワード付きのフォルダのパスワードの SHA-256（16 進）。画面で計算して送ってくる（パスワードそのものはサーバーに送らない）
 */
/**
 * until：この時刻（ミリ秒）までに切り上げる。間に合わなければ、読んだところまで覚えて more を返す（次の呼び出しで続きから）
 */
export async function gofileFiles(
  id: string,
  signal: AbortSignal,
  givenToken?: string | string[],
  allowBrowser = true,
  password?: string,
  until?: number,
): Promise<GofileResult> {
  /** 使ってよいトークン（上から順に。断られたら次へ。全部だめならゲスト） */
  let queue = [...new Set([...(Array.isArray(givenToken) ? givenToken : givenToken ? [givenToken] : []), ...(process.env.GOFILE_TOKEN?.trim() ? [process.env.GOFILE_TOKEN.trim()] : [])])];
  const notes: string[] = [];
  // 前に（どのサーバーでも）読んだフォルダなら、Gofile には聞かずに覚えを使う
  const hit = await cached(id);
  // パスワードを渡されたときは、「パスワード付きで読めなかった」という覚えは使わない（聞き直す）
  if (hit && !(password && hit.error)) {
    thumbsLog(`gofile ${id} files=${hit.files.length} 覚えを使用${hit.error ? `（${hit.error.slice(0, 40)}）` : ""}`);
    return hit;
  }
  await loadBlock();
  // 前に Gofile に断られたトークンは使わない（何度も断られると「聞きすぎ」で止められる）
  if (queue.length) {
    const bad = await badTokens();
    const before = queue.length;
    queue = queue.filter((t) => !(bad[tokenTag(t)] && Date.now() - bad[tokenTag(t)] < BAD_TOKEN_MS));
    if (queue.length < before) notes.push(`断られたトークン ${before - queue.length} 個は使いません`);
  }
  let fixed: string | undefined = queue.shift();
  const fail = (status: string): GofileResult => {
    const error = describe(status);
    thumbsLog(`gofile ${id} files=0 ${status} ${notes.join(" ／ ").slice(0, 300)}`);
    const locked = status === "error-passwordRequired" ? "need" : status === "error-passwordWrong" ? "wrong" : undefined;
    return { files: [], error, detail: notes.join(" ／ ").slice(0, 600) || undefined, ...(locked ? { locked } : {}) };
  };
  if (Date.now() < blockedUntil) {
    notes.push(`止められています（あと ${Math.ceil((blockedUntil - Date.now()) / 60000)} 分・${blockedWhy}）`);
    return fail(blockedByChallenge ? "error-challenge" : "error-blocked");
  }
  if (!allowBrowser) return fail("error-time");

  // Gofile のページを開いたままにしたもの（Gofile 自身のスクリプトが読み込まれている）
  const page = await getSession(ORIGIN, `${ORIGIN}/`, signal, true);
  if (!page) return fail("error-browser");
  const ready = await page
    .waitForFunction(() => typeof (globalThis as unknown as { generateWT?: unknown }).generateWT === "function", { timeout: 8000 })
    .then(() => true)
    .catch(() => false);
  if (!ready) {
    dropSession(ORIGIN);
    // Gofile がこのサーバーのブラウザに「人間かどうかの確認」を出していて、Gofile のページが読み込まれない。
    // 開き直しても同じなので（1 回 16 秒ほどかかる）、30 分は聞きに行かない。確認を機械で通り抜けることはしない
    await block(30 * 60 * 1000, "人間かどうかの確認", true);
    return fail("error-challenge");
  }

  /** ゲストの合言葉（全サーバーで 1 つを使い回す。作りすぎると止められる） */
  const guestToken = async (): Promise<string | null> => {
    if (!guest || Date.now() - guest.at > 6 * 60 * 60 * 1000) {
      const g = await shared<{ token: string; at: number }>("gofileGuest");
      if (g?.token && Date.now() - g.at < 6 * 60 * 60 * 1000) guest = g;
    }
    if (guest && Date.now() - guest.at < 6 * 60 * 60 * 1000) return guest.token;
    const made = await paced(() => page.evaluate(MAKE_GUEST)).catch(() => ({ http: 0, status: "error-network", token: null }));
    notes.push(`ゲスト登録：${made.status}`);
    if (!made.token) {
      if (made.http === 429) await block(15 * 60 * 1000, "ゲスト登録で 429", false);
      firstError ??= made.http === 429 ? "error-rateLimit" : "error-guest";
      return null;
    }
    guest = { token: made.token, at: Date.now() };
    await setShared("gofileGuest", guest);
    return guest.token;
  };
  let firstError: string | undefined;
  let token = fixed ?? (await guestToken());
  if (!token) return fail(firstError ?? "error-guest");
  if (fixed) notes.push("設定したトークンを使用");
  /** 合言葉で断られたら、この回はもう聞かない（断られ続けると「聞きすぎ」で止められる） */
  let stop = false;

  const files: GofileFile[] = [];
  /** フォルダごとの、これまでに受け取った中身の数（続きのページがあるかを決めるため） */
  const seenIn = new Map<string, number>();
  const startedAt = Date.now();
  const stopAt = Math.min(startedAt + MAX_FOLDER_MS, until ?? Infinity);
  // 前の回に読みかけたフォルダなら、読んだところまでを持って、続きのページから聞く
  const part = await partialOf(id);
  /** 前の回までに読んだ数（この回に新しく読んだ分だけを返すため） */
  const before = part?.files.length ?? 0;
  if (part) {
    files.push(...part.files);
    seenIn.set(id, part.seen);
    notes.push(`前の回の続き（${part.nextPage} ページ目から・それまで ${before} 個）`);
  }
  /** 一番上のフォルダで次に聞くページ（0：もう続きはない） */
  let rootNext = part?.nextPage ?? 1;
  /** 中のフォルダの続きのページを、時間切れで聞き残した（続きから読み直せないので、読みかけとしても覚えない） */
  let nestedCut = false;
  /** 時間切れで聞き残したところの数（中のフォルダを「読み終えた」と覚えてよいかを決めるため） */
  let cuts = 0;
  /** 中のフォルダを 1 つ読む。読み終えたら、その中身を覚えておく（次の回は聞かずに使う）。大きなフォルダでも、回を重ねれば読み進められる */
  const visitNested = async (folder: string, level: number): Promise<void> => {
    if (stop || level > 2 || files.length >= MAX_FOLDER_FILES || signal.aborted || Date.now() < blockedUntil) return;
    const key = `${SUB}${folder}`;
    const hit = await cached(key);
    if (hit && !hit.error) {
      const have = new Set(files.map((f) => f.src));
      files.push(...hit.files.filter((f) => !have.has(f.src)).slice(0, MAX_FOLDER_FILES - files.length));
      return;
    }
    // 聞くと区切りの時刻を過ぎそうなら、残りの中のフォルダは次の回に（読み終えたものは覚えてあるので、そこから先を読む）
    if (Date.now() + GAP_MS + 4000 > stopAt) {
      nestedCut = true;
      cuts++;
      return;
    }
    const from = files.length;
    const errBefore = firstError;
    const cutsBefore = cuts;
    await visit(folder, level);
    if (!stop && !signal.aborted && firstError === errBefore && cuts === cutsBefore && files.length < MAX_FOLDER_FILES) {
      await remember(key, files.slice(from));
    }
  };
  const visit = async (folder: string, level: number, retried = false, pageNo = 1): Promise<void> => {
    if (stop || level > 2 || files.length >= MAX_FOLDER_FILES || signal.aborted || Date.now() < blockedUntil) return;
    const answer = await paced(() => page.evaluate(ASK, folder, token!, password ?? null, pageNo)).catch(
      (err): Answer => ({ http: 0, status: "error-browser", json: null, why: err instanceof Error ? err.message.slice(0, 100) : String(err) }),
    );
    notes.push(`${folder}${pageNo > 1 ? `（${pageNo} ページ目）` : ""}：HTTP ${answer.http}・${answer.status}${answer.why ? `（${answer.why}）` : ""}`);
    if (answer.status !== "ok" || !answer.json) {
      // 聞きすぎ・接続元を止められた。続けて聞くと長引くので、10 分は聞かない
      if (answer.http === 429 || answer.status === "error-rateLimit") {
        await block(15 * 60 * 1000, `${answer.status}`, false);
        stop = true;
      }
      if (answer.http === 401 || /token/i.test(answer.status)) {
        if (fixed && token === fixed) {
          // 設定したトークンが断られた（無効・期限切れ）：覚えておいて（24 時間は使わない）、次のトークンに切り替えて聞き直す。
          // 次がなければゲストで 1 回だけ
          await markBad(fixed);
          const next = queue.shift();
          if (next) {
            notes.push(`トークン（…${fixed.slice(-4)}）が断られたので、次のトークン（…${next.slice(-4)}）に切り替え`);
            fixed = next;
            token = next;
            return visit(folder, level, retried, pageNo);
          }
          notes.push(`トークン（…${fixed.slice(-4)}）が断られたので、ゲストに切り替え`);
          fixed = undefined;
          const g = await guestToken();
          if (g && !retried) {
            token = g;
            return visit(folder, level, true, pageNo);
          }
        } else {
          // ゲストの合言葉が使えなくなっていた：次は作り直す
          guest = null;
          await setShared("gofileGuest", { token: "", at: 0 });
        }
        stop = true;
      }
      firstError ??= answer.status;
      return;
    }
    const data = (answer.json.data ?? {}) as Record<string, unknown>;
    if (data.canAccess === false || (data.passwordStatus && data.passwordStatus !== "passwordOk")) {
      const locked = !!(data.password || data.passwordStatus);
      notes.push(`パスワードの状態：${String(data.passwordStatus ?? "なし")}`);
      firstError ??= locked ? (password ? "error-passwordWrong" : "error-passwordRequired") : "error-notPremium";
      return;
    }
    const found = parseContents(answer.json, id, `gofile.io|accountToken=${token}`);
    // 同じファイルを 2 回入れない（ページの指定が効かず、同じページが返ってきたときのため）
    const have = new Set(files.map((f) => f.src));
    const fresh = found.files.filter((f) => !have.has(f.src));
    files.push(...fresh.slice(0, MAX_FOLDER_FILES - files.length));
    const children = (data.children ?? data.contents ?? {}) as Record<string, unknown>;
    const got = data.type === "file" ? 0 : Object.keys(children).length;
    const seen = (seenIn.get(folder) ?? 0) + got;
    seenIn.set(folder, seen);
    for (const n of found.nested) await visitNested(n, level + 1);
    // 続きのページ（ファイルの多いフォルダ）
    // 何も返ってこなかった・新しいファイルがなかった（同じページが返ってきた）ときは、そこで止める
    const more =
      got > 0 &&
      (pageNo === 1 || fresh.length > 0 || found.nested.length > 0) &&
      pageNo < MAX_FOLDER_PAGES &&
      files.length < MAX_FOLDER_FILES &&
      hasNextPage(answer.json, pageNo, got, seen);
    // 中のフォルダの途中で止まっていなければ、一番上のフォルダはここまで読めた
    if (level === 0 && !stop && !signal.aborted) rootNext = more ? pageNo + 1 : 0;
    if (more) {
      // 次を聞くと区切りの時刻を過ぎそうなら、ここで切り上げる（一番上のフォルダなら、次の回に続きから）
      if (Date.now() + GAP_MS + 4000 > stopAt) {
        if (level > 0) {
          nestedCut = true;
          cuts++;
        }
        notes.push(`${folder}：時間切れのため ${pageNo + 1} ページ目からは次の回に`);
        return;
      }
      if (pageNo === 1) notes.push(`${folder}：続きのページあり（1 ページ目 ${got} 件）`);
      await visit(folder, level, false, pageNo + 1);
    }
  };
  try {
    await visit(id, 0, false, rootNext);
  } catch {
    firstError ??= "error-browser";
  }
  // 続きのページが残っていて、そこから読み直せる：読んだところまで覚えて、この回に読んだ分だけ返す
  if (rootNext > 1 && !nestedCut && files.length > before && files.length < MAX_FOLDER_FILES) {
    await remember(id, files, `${PARTIAL}${rootNext}:${seenIn.get(id) ?? 0}`);
    thumbsLog(`gofile ${id} files=${files.length}（この回 ${files.length - before}・続きは ${rootNext} ページ目から） ${notes.join(" ／ ").slice(0, 300)}`);
    return { files: files.slice(before), more: true };
  }
  // 中のフォルダを 1 つも読めないうちに時間切れ：空とは覚えず、次の回に読む
  if (!files.length && nestedCut && !signal.aborted && !stop) {
    thumbsLog(`gofile ${id} files=0（時間切れ。中のフォルダは次の回に） ${notes.join(" ／ ").slice(0, 300)}`);
    return { files: [], more: true };
  }
  if (!files.length) {
    // 消されていた・空だった・有料会員向け・パスワード付きは、しばらく聞き直さない（止められた・断られたは覚えない）
    // パスワードを渡して読めなかったとき（違った）は覚えない（入れ直したら、すぐ聞き直せるように）
    const lasting = !firstError || (!password && /notFound|notPremium|passwordRequired|empty/.test(firstError));
    if (lasting) {
      await clearBlockCount();
      await remember(id, [], describe(firstError ?? "error-empty"));
    }
    return fail(firstError ?? "error-empty");
  }
  await clearBlockCount();
  // 中のフォルダを時間切れで読み残した：読めた分を返し、続きは次の回に（読み終えた中のフォルダは覚えてあるので、聞き直さない）
  // 前の回までに出したものは出し直さない（読み終えた中のフォルダは覚えから毎回入るため）
  const emitted = await emittedOf(id);
  const fresh = (list: GofileFile[]) => (emitted.size ? list.filter((f) => !emitted.has(f.src)) : list);
  if (nestedCut && !signal.aborted && !stop && files.length < MAX_FOLDER_FILES) {
    await remember(id, files, NESTED_PART);
    const out = fresh(files.slice(before));
    thumbsLog(`gofile ${id} files=${files.length}（この回 ${out.length}・中のフォルダの残りは次の回に） ${notes.join(" ／ ").slice(0, 300)}`);
    return { files: out, more: true };
  }
  // 中のフォルダの途中で止められた・時間切れ・中断で、全部そろっていないときは覚えない
  if (!firstError && !nestedCut && rootNext === 0 && !signal.aborted) await remember(id, files);
  const out = fresh(files.slice(before));
  thumbsLog(`gofile ${id} files=${files.length}${before || emitted.size ? `（この回 ${out.length}）` : ""} ${notes.join(" ／ ").slice(0, 300)}`);
  return { files: out };
}
