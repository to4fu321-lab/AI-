import "server-only";
import { randomBytes } from "node:crypto";
import { db } from "./db";
import { driveTarget, startDriveUpload } from "./drive";
import { loadAutoSave } from "./autoSave";
import { driveName, MAX_BYTES, notifySaved, STUCK_MS } from "./revive";
import { safeEqual } from "@/lib/access/locks";
import { thumbsLog } from "./safeFetch";
import { mediaMime } from "./sniff";

/**
 * 無料の保存係（Google Apps Script）。
 *
 * 動画をドライブに保存するとき、Vercel のサーバーを通すと、動画の大きさの分だけ転送代（Fast Origin Transfer）がかかる。
 * そこで、本人の Google アカウントの Apps Script（Google のサーバーで無料で動く小さなプログラム）に、
 * 元のサイトから読んでドライブへ書く「運ぶ作業」をしてもらう。Vercel は「何を・どこへ」を教えるだけ（数 KB）。
 *
 *   Apps Script ──(1) take：次の仕事は？──────────→ Vercel（保存待ちを 1 件渡す）
 *   Apps Script ──(2) 元のサイトから 16MB ずつ読む ─→ 元のサイト
 *   Apps Script ──(3) begin：先頭の中身と大きさ ──→ Vercel（動画か確かめ、ドライブの受付を作って渡す）
 *   Apps Script ──(4) 読んだ分をそのままドライブへ ─→ Google ドライブ
 *   Apps Script ──(5) done / fail ───────────────→ Vercel（記録・通知）
 *
 * Apps Script が 2 時間以上来ていなければ、今までどおり Vercel が保存する（止まっても保存が途切れない）。
 * Apps Script では読めなかったもの（元のサイトが Google のサーバーを断るなど）は、印 "gas:" を付けて Vercel に回す
 */

/** この時間 Apps Script から連絡がなければ、止まったとみなして Vercel が保存を引き継ぐ */
const ALIVE_MS = 2 * 60 * 60 * 1000;

type Pool = NonNullable<Awaited<ReturnType<typeof db>>>;

async function meta<T>(pool: Pool, key: string): Promise<T | null> {
  const r = await pool.query<{ value: T }>("select value from thumbs_patrol_meta where key = $1", [key]).catch(() => null);
  return r?.rows[0]?.value ?? null;
}
async function setMeta(pool: Pool, key: string, value: unknown) {
  await pool.query("insert into thumbs_patrol_meta (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value", [key, JSON.stringify(value)]);
}

/** 保存係の合言葉（なければ作る。rotate で作り直す＝古い Apps Script は使えなくなる） */
export async function saverKey(rotate = false): Promise<string | null> {
  const pool = await db().catch(() => null);
  if (!pool) return null;
  const cur = await meta<{ key: string }>(pool, "saverKey");
  if (cur?.key && !rotate) return cur.key;
  const key = randomBytes(24).toString("base64url");
  await setMeta(pool, "saverKey", { key });
  return key;
}

/** 保存係の様子（画面に出す） */
export async function saverStatus(): Promise<{ hasKey: boolean; seenAt: number | null; active: boolean; saved: number }> {
  const pool = await db().catch(() => null);
  if (!pool) return { hasKey: false, seenAt: null, active: false, saved: 0 };
  const key = await meta<{ key: string }>(pool, "saverKey");
  const seen = await meta<{ at: number; saved?: number }>(pool, "saverSeen");
  const seenAt = typeof seen?.at === "number" ? seen.at : null;
  return { hasKey: !!key?.key, seenAt, active: !!seenAt && Date.now() - seenAt < ALIVE_MS, saved: seen?.saved ?? 0 };
}

/** Apps Script が動いているか（動いていれば、Vercel は保存しない） */
export async function saverActive(): Promise<boolean> {
  return (await saverStatus()).active;
}

/** Apps Script からの呼び出しの合言葉を確かめる */
export async function checkSaverKey(given: unknown): Promise<boolean> {
  if (typeof given !== "string" || given.length < 20) return false;
  const pool = await db().catch(() => null);
  if (!pool) return false;
  const cur = await meta<{ key: string }>(pool, "saverKey");
  return !!cur?.key && safeEqual(given, cur.key);
}

async function seen(pool: Pool, savedOne = false) {
  const cur = await meta<{ at: number; saved?: number }>(pool, "saverSeen");
  await setMeta(pool, "saverSeen", { at: Date.now(), saved: (cur?.saved ?? 0) + (savedOne ? 1 : 0) });
}

/** 元のサイトに送るヘッダー（Cookie は、書かれたドメイン宛てのときだけ） */
function headersFor(src: string, referer: string | null, cookie: string | null): Record<string, string> {
  const h: Record<string, string> = { Accept: "video/*,*/*;q=0.5", "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36" };
  if (referer) h.Referer = referer;
  const m = cookie ? /^([a-z0-9.-]+\.[a-z]{2,})\|([^=;|]+=[^;|]{1,2000})$/i.exec(cookie) : null;
  if (m) {
    const host = new URL(src).hostname.toLowerCase();
    const d = m[1].toLowerCase();
    if (host === d || host.endsWith(`.${d}`)) h.Cookie = m[2];
  }
  return h;
}

export type SaverJob = { fp: string; src: string; headers: Record<string, string>; maxBytes: number };

/** (1) 次の仕事を 1 件渡す（保存中にして、ほかと取り合わない） */
export async function takeJob(): Promise<SaverJob | null> {
  const pool = await db();
  if (!pool) return null;
  await seen(pool);
  if (!(await driveTarget())) return null; // ドライブがつながっていなければ、運べない
  await pool.query(`update thumbs_revive set status = 'found' where status = 'saving' and updated_at < now() - make_interval(secs => $1)`, [STUCK_MS / 1000]);
  const auto = await loadAutoSave();
  // 🌙 自動保存の予約は、いつでも運ぶ（時間帯は「どの時間に見つけたものを予約するか」に使う）
  const skipAuto = !auto.on;
  const row = (
    await pool.query<{ fp: string; found_src: string; found_referer: string | null; found_cookie: string | null }>(
      `update thumbs_revive set status = 'saving', updated_at = now(), tries = tries + 1
       where fp = (select fp from thumbs_revive where status = 'found' and not ($1 and auto) and coalesce(note, '') not like 'gas:%'
                   order by auto asc, found_at asc limit 1 for update skip locked)
       returning fp, found_src, found_referer, found_cookie`,
      [skipAuto],
    )
  ).rows[0];
  if (!row) return null;
  let headers: Record<string, string>;
  try {
    headers = headersFor(row.found_src, row.found_referer, row.found_cookie);
  } catch {
    await failJob(row.fp, "URL が正しくありません", false);
    return takeJob();
  }
  return { fp: row.fp, src: row.found_src, headers, maxBytes: MAX_BYTES };
}

/** (3) 先頭の中身を見て動画か確かめ、ドライブの受付を作って渡す */
export async function beginJob(fp: string, headB64: string, total: number): Promise<{ session: string; auth: string; type: string } | { error: string }> {
  const pool = await db();
  if (!pool) return { error: "データベースがありません" };
  const row = (await pool.query<{ title: string | null; status: string }>("select title, status from thumbs_revive where fp = $1", [fp])).rows[0];
  if (!row || row.status !== "saving") return { error: "この動画は、もう保存待ちではありません" };
  if (!(total > 0) || total > MAX_BYTES) {
    await failJob(fp, `大きすぎるため保存しません（${Math.round(total / 1024 / 1024)}MB）`, false, true);
    return { error: "大きすぎます" };
  }
  const type = mediaMime(new Uint8Array(Buffer.from(headB64, "base64")).subarray(0, 512));
  if (!type || !type.startsWith("video/")) {
    await failJob(fp, "中身が動画ではありませんでした（リンク先が変わった可能性があります）", false);
    return { error: "動画ではありません" };
  }
  const target = await driveTarget();
  if (!target) return { error: "Google ドライブがつながっていません" };
  const { token, session } = await startDriveUpload(target, driveName(row.title, fp, type), type, total);
  await pool.query("update thumbs_revive set updated_at = now() where fp = $1", [fp]);
  return { session, auth: token, type };
}

/** (5) 保存できた */
export async function finishJob(fp: string, fileId: string, size: number, type: string): Promise<void> {
  const pool = await db();
  if (!pool) return;
  const row = (
    await pool.query<{ title: string | null; target: string | null; auto: boolean }>(
      `update thumbs_revive set status = 'saved', blob_path = $2, size = $3, content_type = $4, saved_at = now(), note = null, updated_at = now()
       where fp = $1 returning title, target, auto`,
      [fp, `drive:${fileId}`, size, type],
    )
  ).rows[0];
  await seen(pool, true);
  thumbsLog(`saver saved ${fp} ${size} bytes`);
  if (row) await notifySaved(row.target === "device" ? [row.title || "動画"] : [], row.auto && row.target !== "device" ? 1 : 0);
}

/**
 * (5) 保存できなかった。
 * blocked：元のサイトが Apps Script（Google のサーバー）を断った → 印 "gas:" を付けて Vercel に回す
 *   （🌙 自動保存の予約は Vercel では運ばないので、そこで失敗にする）
 * final：やり直しても無駄（大きすぎる など）
 */
export async function failJob(fp: string, error: string, blocked: boolean, final = false): Promise<void> {
  const pool = await db();
  if (!pool) return;
  const note = `${blocked ? "gas:" : ""}${error}`.slice(0, 200);
  await pool.query(
    `update thumbs_revive set status = case when $3 or tries >= 3 or ($4 and auto) then 'failed' else 'found' end, note = $2, updated_at = now() where fp = $1 and status = 'saving'`,
    [fp, note, final, blocked],
  );
  thumbsLog(`saver failed ${fp} ${note}`);
}
