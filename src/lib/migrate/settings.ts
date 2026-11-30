import "server-only";
import { db, UserError } from "./db";

/**
 * 利用者ごとの設定。いまは 1 つだけ：決まりで分類できなかったメールを、どこで分類するか。
 * - server：このサーバーの AI が分類する（このサービスの費用がかかる）
 * - assistant：つないだ AI 秘書に任せる（AI 秘書が unclassified で受け取り、classify で返す）
 */
export type ClassifyBy = "server" | "assistant";

export interface Settings {
  classifyBy: ClassifyBy;
}

export async function getSettings(userId: string): Promise<Settings> {
  const r = await (await db()).query<{ classify_by: string }>("select classify_by from migrate_users where id = $1", [userId]);
  return { classifyBy: r.rows[0]?.classify_by === "server" ? "server" : "assistant" };
}

export async function setClassifyBy(userId: string, value: unknown): Promise<Settings> {
  if (value !== "server" && value !== "assistant") throw new UserError("分類する場所は server か assistant です");
  await (await db()).query("update migrate_users set classify_by = $2 where id = $1", [userId, value]);
  return { classifyBy: value };
}
