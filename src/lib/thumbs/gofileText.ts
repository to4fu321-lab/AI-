/**
 * 文章（HTML・JSON・投稿の文）の中から、Gofile の共有フォルダの番号（gofile.io/d/番号）を探す。
 *
 * そのまま「gofile.io/d/番号」と書かれていれば簡単だが、実際には次のような形で崩れていることが多い：
 *   - 検索の結果のページは、検索した言葉を太字にする：<em>gofile.io</em>/d/AbCdEf ・ <strong>gofile</strong>.io/d/…
 *     （Yahoo! リアルタイム検索の中身の JSON では \tSTART\tgofile\tEND\t のような印が入る）
 *   - 全角で書く（ｇｏｆｉｌｅ．ｉｏ／ｄ／…）・間に空白やゼロ幅の文字を入れる
 *   - 自動で消されないように崩して書く（gofile . io / gofile[.]io / gofile(.)io / gofile。io / gofile dot io）
 *   - 検索の結果の「URL の道筋」の表示（gofile.io › d › AbCdEf）
 *   - Bing の結果のリンクは、行き先を Base64 にして隠している（bing.com/ck/a?…&u=a1aHR0cHM6Ly9nb2ZpbGUu…）
 * これらを全部ほどいてから探す。
 */

/** そのまま書かれた形（JSON の \/ や %2F も） */
const STRICT_RE = /gofile\.io(?:\/|%2F)d(?:\/|%2F)([\w-]{4,40})(?![\w-]|…|&hellip;|\.\.\.|[\u200B-\u200D\u2060\uFEFF\u00AD]|<(?:wbr|\/?(?:em|b|strong|mark|span))\b|\\t(?:START|END))/gi;
/** 崩して書かれた形（ほどいた後の文章で探す） */
const LOOSE_RE =
  /gofile\s*(?:[.。・]|\[\s*\.\s*\]|\(\s*\.\s*\)|\s+dot\s+|\s)?\s*io\s*(?:\/|›|>|%2F)\s*d\s*(?:\/|›|>|%2F)\s*([\w-]{4,40})(?![\w-]|\.\.\.)/gi;

/** Gofile の共有フォルダの番号らしいか（説明の文の「gofile.io/d/xxxx」「gofile.io/d/here」のような見本は除く） */
function plausible(id: string): boolean {
  if (/^x+$/i.test(id)) return false;
  // 番号は英数字が混ざったもの。英語の単語（ここ・リンク）だけのものは見本
  if (/^(?:here|link|xxx+|abc+|example|your|code|id|folder|file|url)$/i.test(id)) return false;
  return true;
}

export function findGofileIds(text: string, limit = 300): string[] {
  const out = new Set<string>();
  const scan = (s: string, re: RegExp) => {
    for (const m of s.matchAll(re)) {
      if (out.size >= limit) return;
      if (plausible(m[1])) out.add(m[1]);
    }
  };
  const unescaped = text.replace(/\\\//g, "/").replace(/\\u002[fF]/g, "/");
  scan(unescaped, STRICT_RE);

  // 崩して書かれたもの・太字で区切られたもの。gofile の文字がなければ探さない（速さのため）
  if (out.size < limit && /gofile|ｇｏｆｉｌｅ|ＧＯＦＩＬＥ/i.test(unescaped)) {
    const plain = unescaped
      // 文字を飾るだけのタグ（太字・強調・リンク）は取る。区切りになるタグ（<br> など）は空白にする
      .replace(/<\/?(?:em|b|strong|mark|span|wbr|i|u|font|a|small|bdi|bdo)\b[^>]*>/gi, "")
      .replace(/<[^>]{0,500}>/g, " ")
      // Yahoo! リアルタイム検索の強調の印
      .replace(/(?:\\t|\t)(?:START|END)(?:\\t|\t)/g, "")
      // ゼロ幅の文字・やわらかいハイフン
      .replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]|&#(?:8203|x200b|173|xad);|&shy;|&zwj;|&zwnj;/gi, "")
      .replace(/&(?:rsaquo|#8250|#x203a);/gi, "›")
      .replace(/&(?:gt|#62|#x3e);/gi, ">")
      .replace(/&(?:nbsp|#160|#xa0);/gi, " ")
      .replace(/&#(?:47|x2f);/gi, "/")
      .replace(/&#(?:46|x2e);/gi, ".")
      // 全角 → 半角（ｇｏｆｉｌｅ．ｉｏ／ｄ／ → gofile.io/d/）
      .normalize("NFKC");
    scan(plain, LOOSE_RE);
  }

  // Base64 で隠したリンク（Bing の結果のリンク・広告よけの「aHR0cHM6Ly9…」）
  if (out.size < limit) {
    let tries = 0;
    for (const m of unescaped.matchAll(/aHR0c[A-Za-z0-9+/_-]{20,600}/g)) {
      if (tries++ >= 300 || out.size >= limit) break;
      const decoded = decodeBase64(m[0]);
      if (decoded && /gofile/i.test(decoded)) scan(decoded, STRICT_RE);
    }
  }
  return [...out];
}

function decodeBase64(raw: string): string | null {
  try {
    let s = raw.replace(/-/g, "+").replace(/_/g, "/");
    // 4 文字ずつに区切れない端は捨てる（行き先の後ろに別の文字がつながっていることがあるため）
    if (s.length % 4 === 1) s = s.slice(0, -1);
    return atob(s);
  } catch {
    return null;
  }
}
