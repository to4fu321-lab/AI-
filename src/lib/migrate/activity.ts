import "server-only";
import { db } from "./db";
import { clean } from "./parse";

/**
 * 利用者のための操作の記録。AI 秘書がしたことを、AI 秘書を通さずに、画面で確かめられるようにする。
 * 文は、このサーバーが決めた形で作る（AI 秘書が書いた文は入れない）。ドメインやアドレスは、台帳にあるものだけを埋める
 */

const KEEP_DAYS = 180;

export interface Activity {
  at: string;
  /** した AI 秘書の名前（画面からの操作なら null） */
  by: string | null;
  text: string;
}

/** 記録を 1 行足す（失敗しても、操作そのものは止めない） */
export async function logActivity(userId: string, grantId: string | null, text: string): Promise<void> {
  const pool = await db();
  await pool.query("insert into migrate_activity (user_id, grant_id, text) values ($1, $2, $3)", [userId, grantId, clean(text, 300)]).catch((err) => {
    console.error("[migrate] activity", err instanceof Error ? err.message.slice(0, 80) : "failed");
  });
  if (Math.random() < 0.02) await pool.query(`delete from migrate_activity where at < now() - interval '${KEEP_DAYS} days'`).catch(() => {});
}

export async function listActivity(userId: string, limit = 50): Promise<Activity[]> {
  const r = await (await db()).query<{ at: Date; name: string | null; text: string }>(
    "select a.at, g.name, a.text from migrate_activity a left join migrate_grants g on g.id = a.grant_id where a.user_id = $1 order by a.at desc, a.id desc limit $2",
    [userId, limit],
  );
  return r.rows.map((x) => ({ at: x.at.toISOString(), by: x.name, text: x.text }));
}

/** ドメインの一覧を、記録用の短い文にする */
export const listText = (domains: string[], max = 5) => (domains.length > max ? `${domains.slice(0, max).join("、")} ほか ${domains.length - max} 件` : domains.join("、"));
