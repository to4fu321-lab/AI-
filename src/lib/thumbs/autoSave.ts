import "server-only";
import { db } from "./db";

/**
 * 自動保存の設定（サーバーの自動巡回で新しく見つけた動画を、Google ドライブなどに自動で保存する）。
 * thumbs_patrol_meta の "autoSave" に置く
 */
export interface AutoSave {
  on: boolean;
  /** 予約する動画を見つける時間帯（日本時間の時。from から to の手前まで。from === to なら一日中）。この時間に巡回で見つけたものだけを予約し、保存はいつでも行う */
  from: number;
  to: number;
  /** 1 日（日本時間）に自動で保存する本数の上限 */
  perDay: number;
  /** 1 本の大きさの上限（MB。0 なら上限なし。大きさがわからない動画は保存する） */
  maxMB: number;
}

export const AUTO_SAVE_DEFAULT: AutoSave = { on: false, from: 0, to: 0, perDay: 20, maxMB: 1000 };

const hourOk = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 24 ? v : null);

/** 画面から送られてきた設定を、正しい形にする（おかしな値は既定値に） */
export function parseAutoSave(v: unknown): AutoSave {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const num = (x: unknown, min: number, max: number, d: number) => (typeof x === "number" && Number.isFinite(x) ? Math.min(max, Math.max(min, Math.round(x))) : d);
  return {
    on: o.on === true,
    from: hourOk(o.from) ?? AUTO_SAVE_DEFAULT.from,
    to: hourOk(o.to) ?? AUTO_SAVE_DEFAULT.to,
    perDay: num(o.perDay, 1, 500, AUTO_SAVE_DEFAULT.perDay),
    maxMB: num(o.maxMB, 0, 100000, AUTO_SAVE_DEFAULT.maxMB),
  };
}

export async function loadAutoSave(): Promise<AutoSave> {
  const pool = await db().catch(() => null);
  if (!pool) return AUTO_SAVE_DEFAULT;
  const r = await pool.query<{ value: unknown }>("select value from thumbs_patrol_meta where key = 'autoSave'").catch(() => null);
  return parseAutoSave(r?.rows[0]?.value);
}

export async function storeAutoSave(cfg: AutoSave): Promise<void> {
  const pool = await db();
  if (!pool) return;
  await pool.query("insert into thumbs_patrol_meta (key, value) values ('autoSave', $1) on conflict (key) do update set value = excluded.value", [JSON.stringify(cfg)]);
}

/** 日本時間の今の時（0〜23） */
export const jstHour = (now = Date.now()) => new Date(now + 9 * 3600 * 1000).getUTCHours();

/** 今が予約する時間帯か（from === to なら一日中。0 時をまたぐ指定も可） */
export function inWindow(cfg: AutoSave, now = Date.now()): boolean {
  if (cfg.from === cfg.to) return true;
  const h = jstHour(now);
  return cfg.from < cfg.to ? h >= cfg.from && h < cfg.to : h >= cfg.from || h < cfg.to;
}

/** 今日（日本時間）に自動保存の予約に入れた本数 */
export async function autoCountToday(): Promise<number> {
  const pool = await db().catch(() => null);
  if (!pool) return 0;
  const r = await pool
    .query<{ n: string }>(
      "select count(*) as n from thumbs_revive where auto and created_at >= (date_trunc('day', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo')",
    )
    .catch(() => null);
  return Number(r?.rows[0]?.n ?? 0);
}
