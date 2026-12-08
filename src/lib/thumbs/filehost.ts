/**
 * ファイル保存サービス（Google ドライブ・Dropbox・OneDrive など）の「共有リンク」を、
 * ファイルそのものの URL（直リンク）に変える。
 *
 * 共有リンクを開くと、そのサービスの「プレビュー画面」（HTML）が出るだけで、
 * 画面の中の動画は JavaScript で後から出したり、ダウンロードボタンの先にあったりする。
 * ところが多くのサービスには「ファイルそのものを返す決まった URL の形」があるので、
 * 共有リンクを見つけたら、ページを開かずにその形へ書き換える。
 *
 * 書き換えた URL は「動画かもしれない」候補として出し、本当に動画か（中身の先頭のバイト）は後で確かめる。
 * MEGA のように中身が暗号化されているサービスは、ブラウザの中で鍵を使って戻すしかないので対象外。
 */

export interface HostedFile {
  /** ファイルそのものの URL */
  src: string;
  /** サービスの名前（一覧の形式の欄に出す） */
  service: string;
  thumb?: string;
  /** 共有リンクの URL に動画の拡張子が見えていたか（見えていなければ、中身で確かめるまで動画かわからない） */
  sure: boolean;
}

const VIDEO_NAME_RE = /\.(?:mp4|m4v|mov|webm|mkv|avi|wmv|flv|ts|m3u8|3gp|mpg|mpeg|ogv)(?:$|[?#/])/i;

/** URL を base64url にする（OneDrive の共有 API の決まり） */
function base64Url(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

export function hostedFile(raw: string): HostedFile | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const path = u.pathname;
  const sure = VIDEO_NAME_RE.test(decodeURIComponent(path));
  let m: RegExpExecArray | null;

  // --- Google ドライブ：/file/d/ID/view・/open?id=ID・/uc?id=ID ---
  if (host === "drive.google.com" || host === "docs.google.com" || host === "drive.usercontent.google.com") {
    const id =
      /\/file\/d\/([\w-]{20,})/.exec(path)?.[1] ??
      (/^\/(?:open|uc|download)$/.test(path) ? u.searchParams.get("id") : null);
    if (id && /^[\w-]{20,}$/.test(id)) {
      return {
        // confirm=t で「大きいファイルはウイルス検査できません」の確認画面を飛ばす
        src: `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`,
        service: "Google ドライブ",
        thumb: `https://drive.google.com/thumbnail?id=${id}&sz=w640`,
        sure: false,
      };
    }
    return null;
  }

  // --- Dropbox ---
  // ファイルの共有リンク：/s/ID/名前・/scl/fi/ID/名前
  // フォルダの中のファイル：/scl/fo/フォルダ/…/名前.mp4・/sh/フォルダ/…/名前.mp4（最後に拡張子付きの名前があるもの）
  // 「?」より後ろ（rlkey・st などの合言葉）はすべて残し、dl=0 を raw=1 にする（ファイルそのものが、再生できる形で返る）
  // フォルダそのもの（名前のないもの）は書き換えず、ページとして読んで中のファイルのリンクを集める
  if (host === "dropbox.com" || host === "dl.dropbox.com") {
    const file = /^\/(?:s|scl\/fi)\//.test(path) || (/^\/(?:scl\/fo|sh)\//.test(path) && /\/[^/]+\.[a-z0-9]{2,5}$/i.test(path));
    if (!file) return null;
    const out = new URL(`https://www.dropbox.com${path}`);
    for (const [k, v] of u.searchParams) if (k !== "dl" && k !== "raw") out.searchParams.set(k, v);
    out.searchParams.set("raw", "1");
    return { src: out.toString(), service: "Dropbox", sure };
  }

  // --- OneDrive（個人用）：1drv.ms の短縮リンク・onedrive.live.com の共有リンク ---
  // 共有リンクを base64url にして「shares/u!…/root/content」に渡すと、ファイルそのものが返る
  if (host === "1drv.ms" || (host === "onedrive.live.com" && (u.searchParams.has("resid") || u.searchParams.has("cid") || /\/redir|\/embed/.test(path)))) {
    return { src: `https://api.onedrive.com/v1.0/shares/u!${base64Url(raw)}/root/content`, service: "OneDrive", sure };
  }

  // --- SharePoint・OneDrive（仕事用）：/:v:/…（動画）・/:u:/…（ファイル）に download=1 ---
  if (/\.sharepoint\.com$/.test(host) && (m = /^\/:([vu]):\//.exec(path))) {
    const out = new URL(u.toString());
    out.searchParams.set("download", "1");
    return { src: out.toString(), service: "OneDrive", sure: sure || m[1] === "v" };
  }

  // --- pixeldrain：/u/ID → /api/file/ID ---
  if (host === "pixeldrain.com" && (m = /^\/(?:u|api\/file)\/([\w]{6,})/.exec(path))) {
    return {
      src: `https://pixeldrain.com/api/file/${m[1]}`,
      service: "pixeldrain",
      thumb: `https://pixeldrain.com/api/file/${m[1]}/thumbnail`,
      sure: false,
    };
  }

  // --- Box：/s/ID → shared/static/ID（公開リンクのみ）---
  if ((host === "app.box.com" || /\.app\.box\.com$/.test(host)) && (m = /^\/s\/([a-z0-9]{20,})/i.exec(path))) {
    return { src: `https://${u.hostname}/shared/static/${m[1]}`, service: "Box", sure };
  }

  // --- Imgur の .gifv は、中身が MP4 ---
  if (host === "i.imgur.com" && /\.gifv$/i.test(path)) {
    return { src: `https://i.imgur.com${path.replace(/\.gifv$/i, ".mp4")}`, service: "Imgur", sure: true };
  }

  return null;
}

/**
 * ファイル保存サービスの「フォルダ」の共有リンクを、中のファイルの一覧が HTML で読めるページに変える（なければ null）。
 * Google ドライブのフォルダは、そのままだと JavaScript で一覧を出すが、埋め込み用の一覧ページは HTML に書いてある
 */
export function folderListPage(raw: string): string | null {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    if (host === "drive.google.com") {
      const id = /\/drive\/(?:u\/\d+\/)?folders\/([\w-]{20,})/.exec(u.pathname)?.[1];
      if (id) return `https://drive.google.com/embeddedfolderview?id=${id}#list`;
    }
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * 文中に書かれたファイル置き場の共有リンク（リンクになっていなくても拾う）。
 * pixeldrain・Google ドライブ・Dropbox・catbox・ギガファイル便・firestorage・Smash・storage.to・YourImageShare
 */
export const FILE_SHARE_RE =
  /https?:\/\/(?:www\.)?(?:pixeldrain\.com\/[ul]\/\w{6,20}|drive\.google\.com\/file\/d\/[\w-]{20,}|drive\.google\.com\/drive\/folders\/[\w-]{20,}|dropbox\.com\/(?:s|scl\/fi)\/[^\s"'<>\\]{6,200}|(?:files|litter)\.catbox\.moe\/[\w-]+\.\w{2,4}|catbox\.moe\/c\/\w{4,12}|\d{1,3}\.gigafile\.nu\/\d{4}-[0-9a-z]{10,}|firestorage\.jp\/download\/[0-9a-f]{16,}|fromsmash\.com\/[\w~-]{6,40}|storage\.to\/[\w/-]{4,80}|yourimageshare\.com\/[\w/.-]{4,120})/gi;

/**
 * 決まった直リンクの形がなく、「共有ページ」を読んで中のファイルを探す置き場（ホスト → 一覧に出す名前）。
 * ギガファイル便・firestorage・Smash・storage.to・YourImageShare・catbox（アルバム・litterbox も）
 */
const SHARE_PAGE_HOSTS: [RegExp, string][] = [
  [/(?:^|\.)gigafile\.nu$/, "ギガファイル便"],
  [/(?:^|\.)firestorage\.jp$/, "firestorage"],
  [/(?:^|\.)fromsmash\.com$/, "Smash"],
  [/(?:^|\.)storage\.to$/, "storage.to"],
  [/(?:^|\.)yourimageshare\.com$/, "YourImageShare"],
  [/(?:^|\.)catbox\.moe$/, "catbox"],
];

/** 共有ページを読む置き場の URL なら、その名前（違えば null） */
export function shareService(raw: string | undefined): string | null {
  if (!raw) return null;
  let host: string;
  try {
    host = new URL(raw).hostname.toLowerCase();
  } catch {
    return null;
  }
  for (const [re, name] of SHARE_PAGE_HOSTS) if (re.test(host)) return name;
  return null;
}

/** 置き場の「共有ページ」へのリンクか（読んで中のファイルを探すもの。フォルダ・リストも含む） */
export function isSharePage(raw: string): boolean {
  if (/^https?:\/\/(?:www\.)?(?:pixeldrain\.com\/l\/|drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/)/i.test(raw)) return true;
  // catbox のファイルそのもの（files・litter）はページではない
  if (/^https?:\/\/(?:files|litter)\.catbox\.moe\//i.test(raw)) return false;
  return !!shareService(raw);
}

/**
 * 置き場の共有ページの HTML から、ファイルそのものの URL を拾う（そのサービスの決まった形のもの）。
 * - ギガファイル便：ページの URL・ページ内の「1231-abc…」の番号 → download.php?file=番号
 *   （ページを開いたときにもらう Cookie がないとファイルを渡さないので、読むときは Cookie も持ち回る）
 * - それ以外：ページ内に書かれた、そのサービスの中の動画ファイルらしい URL
 */
export function shareFiles(html: string, pageUrl: string): string[] {
  const service = shareService(pageUrl);
  if (!service) return [];
  const out = new Set<string>();
  let u: URL;
  try {
    u = new URL(pageUrl);
  } catch {
    return [];
  }
  const text = html.replace(/\\\//g, "/").replace(/&amp;/g, "&");
  if (service === "ギガファイル便") {
    const ids = new Set<string>();
    const own = /^\/(\d{4}-[0-9a-z]{10,})/i.exec(u.pathname)?.[1];
    if (own) ids.add(own);
    for (const m of text.matchAll(/download\.php\?file=(\d{4}-[0-9a-z]{10,})/gi)) ids.add(m[1]);
    // まとめたファイル（1 つのページに何個もある）は、ページ内の番号として書かれている
    for (const m of text.matchAll(/["'](\d{4}-[0-9a-z]{20,})["']/gi)) ids.add(m[1]);
    for (const id of [...ids].slice(0, 50)) out.add(`${u.origin}/download.php?file=${id}`);
    return [...out];
  }
  const re = /https?:\/\/[\w.-]+\/[^\s"'<>()]{1,300}?\.(?:mp4|m4v|mov|webm|mkv|avi|wmv|flv|ts|m3u8)(?:\?[^\s"'<>()]{0,300})?(?=["'\s<>()]|$)/gi;
  for (const m of text.matchAll(re)) {
    if (shareService(m[0]) === service && out.size < 50) out.add(m[0]);
  }
  return [...out];
}
