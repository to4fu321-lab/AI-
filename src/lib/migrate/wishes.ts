import "server-only";
import { db, UserError, uuid } from "./db";
import { clean } from "./parse";

/**
 * 利用者の要望の覚え書きと、「今はいい」と言われた提案の記録。
 *
 * 要望は、AI 秘書が会話で聞いて、短い文で書く。次の会話でも、別の AI 秘書でも、同じ要望を踏まえて提案できるようにするため。
 * 書いたのは AI 秘書なので、中身は「利用者の指示」としてではなく「覚え書き」として扱う。
 * 画面に一覧を出し、利用者がいつでも消せるようにする
 */

export const MAX_WISHES = 20;
const MAX_LENGTH = 200;

export interface Wish {
  id: string;
  text: string;
  created_at: string;
}

export async function listWishes(userId: string): Promise<Wish[]> {
  const r = await (await db()).query<{ id: string; text: string; created_at: Date }>("select id, text, created_at from migrate_wishes where user_id = $1 order by created_at", [userId]);
  return r.rows.map((w) => ({ id: w.id, text: w.text, created_at: w.created_at.toISOString() }));
}

export async function addWish(userId: string, textInput: unknown, grantId: string | null): Promise<Wish> {
  const text = clean(typeof textInput === "string" ? textInput : "", MAX_LENGTH);
  if (text.length < 2) throw new UserError("要望を、短い文で書いてください");
  const pool = await db();
  const n = await pool.query<{ n: number }>("select count(*)::int as n from migrate_wishes where user_id = $1", [userId]);
  if ((n.rows[0]?.n ?? 0) >= MAX_WISHES) throw new UserError(`覚えておける要望は ${MAX_WISHES} 件までです。古いものを forget_wish で消してから、書いてください`);
  const r = await pool.query<{ id: string; created_at: Date }>("insert into migrate_wishes (user_id, text, grant_id) values ($1, $2, $3) returning id, created_at", [userId, text, grantId]);
  return { id: r.rows[0].id, text, created_at: r.rows[0].created_at.toISOString() };
}

export async function removeWish(userId: string, idInput: unknown): Promise<void> {
  const r = await (await db()).query("delete from migrate_wishes where id = $1 and user_id = $2", [uuid(idInput), userId]);
  if (!r.rowCount) throw new UserError("その要望は、見つかりません");
}

/** いま出さないことにしている提案・質問 */
export async function snoozedKeys(userId: string): Promise<Set<string>> {
  const pool = await db();
  const r = await pool.query<{ key: string }>("select key from migrate_snoozes where user_id = $1 and until > now()", [userId]);
  if (Math.random() < 0.05) await pool.query("delete from migrate_snoozes where until < now()").catch(() => {});
  return new Set(r.rows.map((x) => x.key));
}

/** 提案への答えごとの、次に出すまでの日数 */
const SNOOZE_DAYS = { declined: 30, later: 3, done: 1 } as const;
const KEY = /^(?:leak|stalled|move|ads|ads_manual|unused|graduation|new_services|q:use):[0-9a-f-]{36}$|^q:(?:retire|goal|add)$|^classify$/;

export async function snooze(userId: string, keyInput: unknown, responseInput: unknown): Promise<{ key: string; hidden_days: number }> {
  if (typeof keyInput !== "string" || !KEY.test(keyInput)) throw new UserError("提案の見分け（key）の形が違います。briefing が返した key を、そのまま渡してください");
  const days = typeof responseInput === "string" && Object.hasOwn(SNOOZE_DAYS, responseInput) ? SNOOZE_DAYS[responseInput as keyof typeof SNOOZE_DAYS] : 0;
  if (!days) throw new UserError("response は declined・later・done のどれかです");
  await (await db()).query(
    "insert into migrate_snoozes (user_id, key, until) values ($1, $2, now() + make_interval(days => $3)) on conflict (user_id, key) do update set until = excluded.until",
    [userId, keyInput, days],
  );
  return { key: keyInput, hidden_days: days };
}
