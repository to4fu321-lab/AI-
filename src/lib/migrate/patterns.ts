import "server-only";
import { KINDS, type Kind } from "./classify";
import { db, transaction, UserError } from "./db";
import { patternKey } from "./llm";
import { LOGIN_SUBJECT, rebuild } from "./scan";

/**
 * 決まりで分類できなかったメールを、つないだ AI 秘書に分類してもらう（利用者が「AI 秘書に任せる」にしているとき）。
 *
 * - 渡すのは、件名の形ごとにまとめたもの（差出人のドメイン・差出人の名乗り・番号を伏せた件名・通数・配信停止の印）。本文は無い
 * - AI 秘書の答えは、その利用者の記録にだけ反映する（ほかの利用者の分類には使わない。だまされた答えが、よその人に広がらないように）
 * - AI 秘書の答えでも、なりすましの見分け（届いた数が少ない差出人は「頼っている」にしない）は、これまでどおり効く
 */

const MAX_PATTERNS = 40;
const ID_LENGTH = 16;

interface Group {
  id: string;
  mailbox_id: string;
  domain: string;
  name: string;
  subject: string;
  count: number;
  unsubscribe: boolean;
  subjects: string[];
}

async function groups(userId: string, mailboxIds: string[]): Promise<Group[]> {
  if (!mailboxIds.length) return [];
  const r = await (await db()).query<{ mailbox_id: string; domain: string; subject: string; n: number; name: string; unsub: boolean }>(
    `select mailbox_id, domain, subject, count(*)::int as n, coalesce(max(from_name), '') as name, bool_or(has_unsubscribe) as unsub
     from migrate_messages where user_id = $1 and mailbox_id = any($2) and kind = 'notice' and kind_source = 'rule' and subject <> ''
     group by mailbox_id, domain, subject order by count(*) desc limit 2000`,
    [userId, mailboxIds],
  );
  const map = new Map<string, Group>();
  for (const row of r.rows) {
    const id = patternKey(`${row.mailbox_id}|${row.domain}`, row.subject).slice(0, ID_LENGTH);
    const g = map.get(id);
    if (g) {
      g.count += row.n;
      g.subjects.push(row.subject);
      g.unsubscribe ||= row.unsub;
    } else map.set(id, { id, mailbox_id: row.mailbox_id, domain: row.domain, name: row.name, subject: row.subject, count: row.n, unsubscribe: row.unsub, subjects: [row.subject] });
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}

/** AI 秘書に渡す、分類待ちの件名の形（多い順に 40 個まで）と、残りの数 */
export async function listUnclassified(userId: string, mailboxIds: string[]): Promise<{ total: number; patterns: Omit<Group, "subjects" | "mailbox_id">[] }> {
  const all = await groups(userId, mailboxIds);
  return { total: all.length, patterns: all.slice(0, MAX_PATTERNS).map(({ subjects: _s, mailbox_id: _m, ...p }) => (void _s, void _m, p)) };
}

/** AI 秘書の分類を、記録に反映する。返すのは、反映できた形の数とメールの通数 */
export async function applyClassification(userId: string, mailboxIds: string[], items: { pattern: string; kind: string }[]): Promise<{ applied: number; messages: number; unknown: string[] }> {
  if (!items.length || items.length > 100) throw new UserError("1 回に返せるのは、1〜100 個です");
  for (const it of items) if (!(KINDS as readonly string[]).includes(it.kind)) throw new UserError(`kind は ${KINDS.join("・")} のどれかです`);
  const byId = new Map((await groups(userId, mailboxIds)).map((g) => [g.id, g]));
  const unknown: string[] = [];
  const updates: { mailbox_id: string; domain: string; subject: string; kind: Kind; label: string }[] = [];
  for (const it of items) {
    const g = byId.get(it.pattern);
    if (!g) {
      unknown.push(it.pattern.slice(0, 20));
      continue;
    }
    const kind = it.kind as Kind;
    for (const subject of g.subjects) updates.push({ mailbox_id: g.mailbox_id, domain: g.domain, subject, kind, label: LOGIN_SUBJECT[kind] ?? subject });
  }
  if (!updates.length) return { applied: 0, messages: 0, unknown };
  const messages = await transaction(async (client) => {
    const r = await client.query(
      `update migrate_messages m set kind = x.kind, subject = x.label, kind_source = 'assistant'
       from jsonb_to_recordset($2::jsonb) as x(mailbox_id uuid, domain text, subject text, kind text, label text)
       where m.user_id = $1 and m.mailbox_id = x.mailbox_id and m.kind = 'notice' and m.kind_source = 'rule' and m.domain = x.domain and m.subject = x.subject`,
      [userId, JSON.stringify(updates)],
    );
    for (const boxId of new Set(updates.map((u) => u.mailbox_id))) {
      await rebuild(client, { id: boxId, user_id: userId }, [...new Set(updates.filter((u) => u.mailbox_id === boxId).map((u) => u.domain))]);
    }
    return r.rowCount ?? 0;
  });
  return { applied: items.length - unknown.length, messages, unknown };
}
