import "server-only";
import { db } from "./db";
import { thumbsLog } from "./safeFetch";

/**
 * 中継（/api/thumbs/media）で送った量を数える。
 *
 * 中継した動画は、その大きさの分だけ Vercel の転送代（Fast Origin Transfer）がかかる。
 * 1 日に数百 GB 流れて請求が出たことがあるので、
 * - 日ごと・使い道ごと（再生・サムネ作り・ダウンロードなど）の量をデータベースに残す（何が多いかわかるように）
 * - 1 日の上限を超えたら、動画の中継を止める（画像と、ごく小さい読み込みは続ける）
 * 日付は日本時間で区切る。上限は環境変数 THUMBS_RELAY_CAP_GB（なければ 15 GB、0 なら上限なし）
 */

export type RelayUse = "play" | "thumb" | "dl" | "check" | "img" | "hls" | "other";
const USES: RelayUse[] = ["play", "thumb", "dl", "check", "img", "hls", "other"];

export function relayUse(raw: string | null): RelayUse {
  return USES.includes(raw as RelayUse) ? (raw as RelayUse) : "other";
}

/** 1 日の上限（バイト）。0 なら上限なし */
export function relayCapBytes(): number {
  const gb = Number(process.env.THUMBS_RELAY_CAP_GB ?? "15");
  return Number.isFinite(gb) && gb > 0 ? gb * 1024 ** 3 : 0;
}

/** 日本時間の今日の日付（"2026-12-11"） */
function today(): string {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
}
const keyFor = (day: string) => `relay:${day}`;

export type RelayDay = { day: string; bytes: number; byUse: Partial<Record<RelayUse, number>> };

/** 送ったけれど、まだデータベースに書いていない量（小さいものはまとめて書く） */
const unsaved = new Map<RelayUse, number>();
let unsavedTotal = 0;
let unsavedDay = today();
/** データベースから読んだ今日の量（何度も読まないように、しばらく覚えておく） */
let known: { day: string; bytes: number; at: number } | null = null;

/** 今日これまでに送った量（バイト） */
export async function relayUsedToday(): Promise<number> {
  const day = today();
  if (known && known.day === day && Date.now() - known.at < 30_000) return known.bytes + (unsavedDay === day ? unsavedTotal : 0);
  const pool = await db().catch(() => null);
  if (!pool) return unsavedDay === day ? unsavedTotal : 0;
  const r = await pool.query<{ value: { bytes?: number } }>("select value from thumbs_patrol_meta where key = $1", [keyFor(day)]).catch(() => null);
  known = { day, bytes: Number(r?.rows[0]?.value?.bytes) || 0, at: Date.now() };
  return known.bytes + (unsavedDay === day ? unsavedTotal : 0);
}

/** 今日の量と使い道ごとの内訳（画面に出す） */
export async function relayToday(): Promise<RelayDay & { cap: number }> {
  const day = today();
  const pool = await db().catch(() => null);
  const r = pool ? await pool.query<{ value: Record<string, number> }>("select value from thumbs_patrol_meta where key = $1", [keyFor(day)]).catch(() => null) : null;
  const v = r?.rows[0]?.value ?? {};
  const byUse: Partial<Record<RelayUse, number>> = {};
  for (const u of USES) if (Number(v[u]) > 0) byUse[u] = Number(v[u]);
  return { day, bytes: Number(v.bytes) || 0, byUse, cap: relayCapBytes() };
}

async function flush() {
  if (!unsavedTotal) {
    unsavedDay = today();
    return;
  }
  // データベースがなければ、このサーバーの中だけで数え続ける（日付が変わったら 0 から）
  const pool = await db().catch(() => null);
  if (!pool) {
    if (unsavedDay !== today()) {
      unsaved.clear();
      unsavedTotal = 0;
      unsavedDay = today();
    }
    return;
  }
  const day = unsavedDay;
  const parts = [...unsaved];
  const total = unsavedTotal;
  unsaved.clear();
  unsavedTotal = 0;
  unsavedDay = today();
  // 使い道ごとの量と合計を、足し算で書き込む（同時に別の中継が書いても数え落とさない）
  const add: Record<string, number> = { bytes: total };
  for (const [u, n] of parts) add[u] = n;
  await pool
    .query(
      `insert into thumbs_patrol_meta (key, value) values ($1, $2::jsonb)
       on conflict (key) do update set value = thumbs_patrol_meta.value || (
         select jsonb_object_agg(k, coalesce((thumbs_patrol_meta.value->>k)::bigint, 0) + (excluded.value->>k)::bigint)
         from jsonb_object_keys(excluded.value) as k
       )`,
      [keyFor(day), JSON.stringify(add)],
    )
    .catch((err) => thumbsLog(`中継の量を書けませんでした：${err instanceof Error ? err.message.slice(0, 100) : err}`));
  if (known && known.day === day) known.bytes += total;
}

/** 送った量を足す。ある程度たまったら（または日付が変わったら）データベースに書く */
export async function addRelay(use: RelayUse, bytes: number): Promise<void> {
  if (!(bytes > 0)) return;
  if (unsavedDay !== today()) await flush();
  unsaved.set(use, (unsaved.get(use) ?? 0) + bytes);
  unsavedTotal += bytes;
  if (unsavedTotal >= 4 * 1024 * 1024) await flush();
}

/**
 * 流れる中身を数える。終わったとき（読み切った・途中で切られた）に量を足す。
 * 大きいもの（1 MB 以上）は記録にも残す（何がたくさん流れたか後で調べられるように）
 */
export function meter(source: ReadableStream<Uint8Array>, use: RelayUse, label: string): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  let sent = 0;
  let done = false;
  const finish = (how: string) => {
    if (done) return;
    done = true;
    if (sent >= 1024 * 1024) thumbsLog(`中継 ${use} ${(sent / 1024 / 1024).toFixed(1)}MB ${how} ${label.slice(0, 100)}`);
    void addRelay(use, sent);
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done: end, value } = await reader.read();
        if (end) {
          finish("読み切り");
          controller.close();
          return;
        }
        sent += value.byteLength;
        controller.enqueue(value);
      } catch (err) {
        finish("失敗");
        controller.error(err);
      }
    },
    cancel() {
      finish("途中で終了");
      void reader.cancel().catch(() => {});
    },
  });
}
