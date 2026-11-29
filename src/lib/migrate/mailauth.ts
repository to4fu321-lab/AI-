import { serviceDomain } from "./parse";

/**
 * 「このメールは、本当に差出人のドメインから来たか」を、Gmail が受け取ったときに書いた確かめの結果から読む。
 * 通信もデータベースも使わない。
 *
 * - 見るのは、いちばん上の Authentication-Results（Gmail が書いた行）だけ。差出人が自分で書いた行は信じない
 * - 「どこかのドメインの署名が通った」だけでは足りない。通った署名のドメインが、差出人（From）のドメインと同じ組織のものであること
 *   （DMARC が通っている、または DKIM の署名のドメインが From とそろっている）
 */
export function senderVerified(results: string[] | undefined, fromAddress: string): boolean {
  const from = serviceDomain(fromAddress);
  const top = (results ?? [])[0];
  if (!from || !top) return false;
  const parts = top.split(";").map((p) => p.trim());
  if (parts[0]?.toLowerCase() !== "mx.google.com") return false;
  const same = (host: string | undefined) => !!host && serviceDomain(`x@${host.replace(/^@/, "")}`) === from;
  for (const p of parts.slice(1)) {
    // 項目の先頭が「dmarc=pass」「dkim=pass」であること（ほかの項目の値の中に同じ文字が紛れていても、数えない）
    if (/^dmarc=pass\b/i.test(p) && same(/\bheader\.from=([^\s;()]+)/i.exec(p)?.[1])) return true;
    if (/^dkim=pass\b/i.test(p) && (same(/\bheader\.d=([^\s;()]+)/i.exec(p)?.[1]) || same(/\bheader\.i=([^\s;()]+)/i.exec(p)?.[1]?.split("@").pop()))) return true;
  }
  return false;
}
