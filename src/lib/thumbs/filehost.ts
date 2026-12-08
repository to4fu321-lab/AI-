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
  [/(?:^|\.)fromsmash\.com?$/, "Smash"],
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

/** ギガファイル便の共有ページに載っているファイル（番号・名前・大きさ） */
export interface GigafileEntry {
  id: string;
  name?: string;
  size?: string;
}

const stripTags = (x: string) =>
  x
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

/**
 * ギガファイル便の共有ページから、ファイルの一覧を読む（オープンソースのダウンローダー gfile と同じ読み方）。
 * - まとめページ（#contents_matomete）：.matomete_file ごとに、ボタンの download(番号, 'ファイルの番号') と、
 *   .matomete_file_info の 2 つ目（名前）・3 つ目（「（1.2 GB）」の大きさ）
 * - 1 つだけのページ：ページの URL の番号、名前は #dl、大きさは .dl_size
 */
export function gigafileFiles(html: string, pageUrl: string): GigafileEntry[] {
  const out: GigafileEntry[] = [];
  const seen = new Set<string>();
  const push = (e: GigafileEntry) => {
    if (seen.has(e.id) || out.length >= 50) return;
    seen.add(e.id);
    out.push(e);
  };
  if (/id=["']contents_matomete["']/i.test(html)) {
    const chunks = html.split(/class=["'][^"']*\bmatomete_file\b(?!_)[^"']*["']/i).slice(1);
    for (const chunk of chunks) {
      const id = /download\(\s*\d+\s*,\s*['"](\d{4}-[0-9a-z]{10,})['"]/i.exec(chunk)?.[1];
      if (!id) continue;
      const info = /class=["'][^"']*\bmatomete_file_info\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(chunk)?.[1] ?? chunk;
      const spans = [...info.matchAll(/<span\b[^>]*>([\s\S]*?)<\/span>/gi)].map((m) => stripTags(m[1]));
      const size = /（(.+?)）/.exec(spans[2] ?? "")?.[1];
      push({ id, name: spans[1] || undefined, size });
    }
  }
  let u: URL | null = null;
  try {
    u = new URL(pageUrl);
  } catch {
    /* ignore */
  }
  const own = u ? /^\/(\d{4}-[0-9a-z]{10,})$/i.exec(u.pathname)?.[1] : undefined;
  if (own && !out.length) {
    const name = /<[^>]+\bid=["']dl["'][^>]*>([\s\S]*?)<\/[a-z]+>/i.exec(html)?.[1];
    const size = /class=["'][^"']*\bdl_size\b[^"']*["'][^>]*>([\s\S]*?)</i.exec(html)?.[1];
    push({ id: own, name: name ? stripTags(name) || undefined : undefined, size: size ? stripTags(size) || undefined : undefined });
  }
  // 形が変わっていて読めなかったときの予備：ボタンの download(番号, '番号') をそのまま拾う
  if (!out.length) for (const m of html.matchAll(/download\(\s*\d+\s*,\s*['"](\d{4}-[0-9a-z]{10,})['"]/gi)) push({ id: m[1] });
  return out;
}

/** ファイルの名前から、動画ではないとはっきりわかるか（圧縮ファイル・文書など。名前が隠されている・拡張子がないものは false） */
export function clearlyNotVideo(name: string | undefined): boolean {
  if (!name || name.includes("*")) return false;
  const ext = /\.([a-z0-9]{1,5})$/i.exec(name.trim())?.[1];
  return !!ext && !VIDEO_NAME_RE.test(`.${ext}`);
}

/** 置き場の共有ページの中の、ファイルそのものの候補 */
export interface ShareFile {
  src: string;
  title?: string;
}

/**
 * 置き場の共有ページの HTML から、ファイルそのものの URL を拾う（そのサービスの決まった形のもの）。
 * - ギガファイル便：ページに載ったファイルの番号 → download.php?file=番号。名前で動画でないとわかるもの（ZIP など）は外す
 *   （ページを開いたときにもらう Cookie がないとファイルを渡さないので、読むときは Cookie も持ち回る）
 * - それ以外：ページ内に書かれた、そのサービスの中の動画ファイルらしい URL
 */
export function shareFiles(html: string, pageUrl: string): ShareFile[] {
  const service = shareService(pageUrl);
  if (!service) return [];
  let u: URL;
  try {
    u = new URL(pageUrl);
  } catch {
    return [];
  }
  const text = html.replace(/\\\//g, "/").replace(/&amp;/g, "&");
  if (service === "ギガファイル便") {
    return gigafileFiles(text, pageUrl)
      .filter((f) => !clearlyNotVideo(f.name))
      .map((f) => ({ src: `${u.origin}/download.php?file=${f.id}`, title: f.name && !f.name.includes("*") ? f.name : undefined }));
  }
  const out = new Set<string>();
  const re = /https?:\/\/[\w.-]+\/[^\s"'<>()]{1,300}?\.(?:mp4|m4v|mov|webm|mkv|avi|wmv|flv|ts|m3u8)(?:\?[^\s"'<>()]{0,300})?(?=["'\s<>()]|$)/gi;
  for (const m of text.matchAll(re)) {
    if (shareService(m[0]) === service && out.size < 50) out.add(m[0]);
  }
  return [...out].map((src) => ({ src }));
}

/** 置き場ごとの色（共有ページのタイルの表紙に使う） */
const SHARE_COLORS: Record<string, string> = {
  ギガファイル便: "#e11d48",
  firestorage: "#ea580c",
  Smash: "#7c3aed",
  "storage.to": "#0891b2",
  YourImageShare: "#16a34a",
  catbox: "#475569",
};

/**
 * 画像のない共有ページのタイルの表紙（SVG の data URL）。置き場の名前と、ファイルの名前・大きさ・印（ZIP・鍵付きなど）を描く。
 * 画像が取れない置き場でも、何のファイルかが一覧で見分けられるように
 */
/** 文字の幅（全角は半角 2 つ分）で数えて、はみ出す分を「…」で縮める。ファイルの名前は、最後（拡張子）が見えるように真ん中を縮める */
function fitWidth(text: string, max: number): string {
  const chars = [...text];
  const w = (c: string) => (/[\u0000-\u00ff\uff61-\uff9f]/.test(c) ? 1 : 2);
  const total = chars.reduce((n, c) => n + w(c), 0);
  if (total <= max) return text;
  const tail: string[] = [];
  if (/\.[a-z0-9]{1,5}$/i.test(text)) {
    for (let i = chars.length - 1, n = 0; i >= 0 && n + w(chars[i]) <= 10; i--) {
      n += w(chars[i]);
      tail.unshift(chars[i]);
    }
  }
  let room = max - 1 - tail.reduce((n, c) => n + w(c), 0);
  const head: string[] = [];
  for (const c of chars) {
    if ((room -= w(c)) < 0) break;
    head.push(c);
  }
  return `${head.join("")}…${tail.join("")}`;
}

export function shareCard(service: string, lines: string[]): string {
  const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const color = SHARE_COLORS[service] ?? "#334155";
  const body = lines
    .filter(Boolean)
    .slice(0, 3)
    .map((l, i) => `<text x="16" y="${112 + i * 26}" font-size="${i === 0 ? 19 : 16}" fill="#fff" fill-opacity="${i === 0 ? 1 : 0.85}">${esc(fitWidth(l, i === 0 ? 29 : 34))}</text>`)
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200"><rect width="320" height="200" fill="${color}"/><text x="16" y="56" font-size="28" font-weight="bold" fill="#fff" font-family="sans-serif">${esc(service)}</text><g font-family="sans-serif">${body}</g></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
