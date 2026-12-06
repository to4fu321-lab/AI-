/**
 * 動画ファイルの先頭（と、必要なら末尾）の数百 KB から、「本当の入れ物の形式」と「映像・音声の圧縮の方式（コーデック）」を読み取る。
 *
 * 名前が .mp4 でも、中身が MKV・AVI・FLV だったり、MP4 でも iPhone が再生できない圧縮の方式
 * （AV1・VP9・MPEG-4 Part 2、「hev1」という名札の H.265 など）だったりする。
 * 再生できなかったときに、その理由を正確に伝えるために使う。画面（ブラウザ）でもサーバーでも動く。
 */

export interface MediaInfo {
  /** 入れ物の形式（mp4・mkv/webm・avi・flv・mpeg-ts・unknown） */
  container: "mp4" | "mkv/webm" | "avi" | "flv" | "mpeg-ts" | "html" | "unknown";
  /** 映像の方式の名札（avc1・hvc1・hev1・av01・vp09・mp4v など。わからなければ undefined） */
  video?: string;
  /** 音声の方式の名札（mp4a・ac-3・ec-3・Opus・fLaC など） */
  audio?: string;
  /** MP4 の目次（moov）が見つかったか。先頭になければ末尾を読むと見つかることがある */
  moovFound: boolean;
}

const fourcc = (b: Uint8Array, o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];

/** 中に箱（box）が入っている箱。ここに入っていく */
const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl", "edts", "dinf"]);

/** 先頭の数バイトで、入れ物の形式を見分ける */
export function containerOf(b: Uint8Array): MediaInfo["container"] {
  if (b.length < 12) return "unknown";
  if (fourcc(b, 4) === "ftyp" || ["moov", "mdat", "free", "wide", "skip"].includes(fourcc(b, 4))) return "mp4";
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "mkv/webm";
  if (fourcc(b, 0) === "RIFF" && fourcc(b, 8) === "AVI ") return "avi";
  if (b[0] === 0x46 && b[1] === 0x4c && b[2] === 0x56) return "flv";
  if (b[0] === 0x47 && (b.length < 189 || b[188] === 0x47)) return "mpeg-ts";
  const head = new TextDecoder().decode(b.subarray(0, 200)).trimStart().toLowerCase();
  if (head.startsWith("<!doctype") || head.startsWith("<html")) return "html";
  return "unknown";
}

/**
 * 箱を順に読み、stsd（方式の名札が書いてある箱）から映像・音声の名札を集める。
 * hdlr（その trak が映像か音声か）を見て分ける
 */
function walk(b: Uint8Array, start: number, end: number, out: { video?: string; audio?: string; moov: boolean }, handler: { kind?: string }) {
  let o = start;
  while (o + 8 <= end) {
    let size = u32(b, o);
    const type = fourcc(b, o + 4);
    let header = 8;
    if (size === 1) {
      // 64 ビットの大きさ（大きな mdat など）。上位 32 ビットが 0 でなければ、この範囲には収まらない
      if (o + 16 > end || u32(b, o + 8) !== 0) return;
      size = u32(b, o + 12);
      header = 16;
    } else if (size === 0) size = end - o;
    if (size < header) return;
    const boxEnd = Math.min(end, o + size);
    if (type === "moov") out.moov = true;
    if (type === "trak") {
      const h: { kind?: string } = {};
      walk(b, o + header, boxEnd, out, h);
    } else if (CONTAINERS.has(type)) {
      walk(b, o + header, boxEnd, out, handler);
    } else if (type === "hdlr" && o + header + 12 <= boxEnd) {
      // version/flags(4) + pre_defined(4) + handler_type(4)
      handler.kind = fourcc(b, o + header + 8);
    } else if (type === "stsd" && o + header + 16 <= boxEnd) {
      // version/flags(4) + entry_count(4) + 最初の項目（size(4) + 名札(4)）
      const tag = fourcc(b, o + header + 12);
      if (handler.kind === "vide") out.video ??= tag;
      else if (handler.kind === "soun") out.audio ??= tag;
      else if (/^(?:avc|hvc|hev|av01|vp0|mp4v|dvh)/.test(tag)) out.video ??= tag;
      else if (/^(?:mp4a|ac-3|ec-3|Opus|fLaC|alac)/.test(tag)) out.audio ??= tag;
    }
    if (size === 0 || boxEnd <= o) return;
    o = boxEnd;
  }
}

/**
 * ファイルの一部から、形式と方式を読む。
 * head：ファイルの先頭。tail：ファイルの末尾（目次が後ろにある MP4 のため。なくてもよい）
 */
export function readMediaInfo(head: Uint8Array, tail?: Uint8Array): MediaInfo {
  const container = containerOf(head);
  const info: MediaInfo = { container, moovFound: false };
  if (container === "mkv/webm") {
    // MKV・WebM は方式の名前が文字で入っている（V_VP9・V_AV1・V_MPEG4/ISO/AVC など）
    const text = new TextDecoder("latin1").decode(head.subarray(0, 512 * 1024));
    info.video = /V_(?:VP9|VP8|AV1|MPEGH\/ISO\/HEVC|MPEG4\/ISO\/AVC|MPEG4\/ISO\/ASP)/.exec(text)?.[0];
    info.audio = /A_(?:OPUS|VORBIS|AAC|AC3|EAC3|FLAC|MPEG\/L3)/.exec(text)?.[0];
    return info;
  }
  if (container !== "mp4") return info;
  const out: { video?: string; audio?: string; moov: boolean } = { moov: false };
  walk(head, 0, head.length, out, {});
  if (!out.moov && tail) {
    // 末尾の切れ端は箱の区切りから始まらないので、「moov」の文字を探して、その 4 バイト前から読む
    for (let i = 4; i + 4 <= tail.length; i++) {
      if (tail[i] === 0x6d && tail[i + 1] === 0x6f && tail[i + 2] === 0x6f && tail[i + 3] === 0x76) {
        const size = u32(tail, i - 4);
        if (size >= 8 && i - 4 + size <= tail.length) {
          walk(tail, i - 4, i - 4 + size, out, {});
          if (out.moov) break;
        }
      }
    }
  }
  info.video = out.video;
  info.audio = out.audio;
  info.moovFound = out.moov;
  return info;
}

/** 名札を、人が読める名前にする */
export function codecName(tag: string | undefined): string {
  if (!tag) return "不明";
  const t = tag.trim();
  if (/^avc[13]$|V_MPEG4\/ISO\/AVC/.test(t)) return "H.264";
  if (t === "hvc1") return "H.265（HEVC）";
  if (t === "hev1") return "H.265（HEVC・hev1 の名札）";
  if (/^dv[hav][1e]$/.test(t)) return "Dolby Vision";
  if (/^av01$|V_AV1/.test(t)) return "AV1";
  if (/^vp09$|V_VP9/.test(t)) return "VP9";
  if (/V_VP8/.test(t)) return "VP8";
  if (/^mp4v$|V_MPEG4\/ISO\/ASP/.test(t)) return "MPEG-4 Part 2（古い形式）";
  if (/V_MPEGH\/ISO\/HEVC/.test(t)) return "H.265（HEVC）";
  if (t === "mp4a" || t === "A_AAC") return "AAC";
  if (t === "ac-3" || t === "A_AC3") return "Dolby Digital（AC-3）";
  if (t === "ec-3" || t === "A_EAC3") return "Dolby Digital Plus";
  if (t === "Opus" || t === "A_OPUS") return "Opus";
  if (t === "fLaC" || t === "A_FLAC") return "FLAC";
  if (t === "A_VORBIS") return "Vorbis";
  if (t === "A_MPEG/L3") return "MP3";
  return t;
}

/**
 * ブラウザに「この方式を再生できるか」を聞くための、代表的な書き方（いくつか）。
 * canPlayType は、書き方の「レベル」（大きさの上限）が端末の対応を超えていると「できない」と答えるので、
 * 1 つだけで決めつけず、低いレベル・高いレベルを両方聞いて、1 つでも「できる」と答えれば再生できるとみなす
 */
export function codecProbes(tag: string | undefined): string[] {
  switch (tag) {
    case "avc1":
    case "avc3":
      return [`video/mp4; codecs="${tag}.42E01E"`, `video/mp4; codecs="${tag}.640028"`];
    case "hvc1":
    case "hev1":
      return [`video/mp4; codecs="${tag}.1.6.L93.B0"`, `video/mp4; codecs="${tag}.1.6.L120.B0"`];
    case "av01":
      return ["00M.08", "01M.08", "04M.08", "05M.08", "08M.08", "00M.10", "05M.10"].map((c) => `video/mp4; codecs="av01.0.${c}"`);
    case "vp09":
      return ['video/mp4; codecs="vp09.00.10.08"', 'video/mp4; codecs="vp09.00.41.08"'];
    case "mp4v":
      return ['video/mp4; codecs="mp4v.20.8"'];
    default:
      return [];
  }
}
