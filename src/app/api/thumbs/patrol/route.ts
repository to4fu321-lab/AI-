import { guardApi } from "@/lib/access/locks";
import { autoCountToday, loadAutoSave, parseAutoSave, storeAutoSave } from "@/lib/thumbs/autoSave";
import { reviveConfigured } from "@/lib/thumbs/revive";
import { db, dbConfigured } from "@/lib/thumbs/db";
import { runPatrol } from "@/lib/thumbs/patrol";
import { saverKey, saverStatus } from "@/lib/thumbs/saver";
import { relayToday } from "@/lib/thumbs/relayMeter";

/**
 * サーバー側の自動巡回の設定と、たまった結果の受け渡し。
 *   GET  ?since=時刻（ミリ秒）… 設定（登録サイトの一覧も）と、その時刻より後に見つかったもの（今も登録されているサイトの分だけ）
 *   POST { op: "add", site: { url, settings }, intervalMin } … 登録サイト（☆）を 1 つ足す
 *   POST { op: "remove", url } … 登録サイトを 1 つ外す（外した記録を残す）
 *   POST { intervalMin, exclude } … 巡回の間隔と除外リストを保存
 *   POST { saver: "key" | "rotate" } … 無料の保存係（Google Apps Script）の合言葉（rotate は作り直し）
 *   POST { autoSave } … 自動保存（巡回で新しく見つけた動画を、決めた時間帯に自動で保存）の設定
 *   POST { sites, intervalMin, exclude } … 古い画面からの一覧（足すだけ。外した記録のあるサイトは足さない）
 *
 * 登録サイトは、一覧を丸ごと置き換えず「足す」「外す」の操作だけで変える。
 * 丸ごと置き換えると、☆ が空の端末（ホーム画面のアプリと Safari は保存場所が別）や古い画面を開いたままの端末が
 * 一覧を送ったときに、ほかの端末の ☆ まで消えてしまうため
 *   POST { run: true } … 今すぐ巡回 / { run: "due" } … 時刻になったサイトだけ巡回
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const isHttp = (v: unknown): v is string => typeof v === "string" && /^https?:\/\//.test(v) && v.length < 2000;

/** サーバーで巡回する登録サイトの上限 */
const MAX_SERVER_SITES = 10;
/** 外した記録を残す日数 */
const REMOVED_KEEP_MS = 90 * 24 * 60 * 60 * 1000;

type Pool = NonNullable<Awaited<ReturnType<typeof db>>>;

/** ☆ を外したサイトの記録（URL → 外した時刻）。古いものは忘れる */
async function removedSites(pool: Pool): Promise<Record<string, number>> {
  const r = await pool.query<{ value: Record<string, number> }>("select value from thumbs_patrol_meta where key = 'sites_removed'");
  const all = r.rows[0]?.value ?? {};
  const out: Record<string, number> = {};
  for (const [url, at] of Object.entries(all)) if (typeof at === "number" && Date.now() - at < REMOVED_KEEP_MS) out[url] = at;
  return out;
}

async function saveRemoved(pool: Pool, removed: Record<string, number>) {
  await pool.query("insert into thumbs_patrol_meta (key, value) values ('sites_removed', $1) on conflict (key) do update set value = excluded.value", [
    JSON.stringify(removed),
  ]);
}

export async function GET(request: Request) {
  const denied = await guardApi(request, "/api/thumbs/patrol");
  if (denied) return denied;
  if (!dbConfigured()) return Response.json({ configured: false });
  try {
    const pool = await db();
    if (!pool) return Response.json({ configured: false });
    const since = Number(new URL(request.url).searchParams.get("since")) || 0;
    const sites = await pool.query(
      "select url, settings, interval_min, extract(epoch from last_run) * 1000 as last_run, last_found, last_note from thumbs_patrol_sites order by created_at",
    );
    // ☆ を外したサイトの分は渡さない（外した直後に、走っていた巡回が見つけたものが届いて、サイトの行が復活しないように）
    const items = await pool.query(
      `select id, site_url, kind, data, extract(epoch from found_at) * 1000 as found_at from thumbs_patrol_items
       where found_at > to_timestamp($1 / 1000.0) and site_url in (select url from thumbs_patrol_sites)
       order by found_at asc limit 3000`,
      [since],
    );
    // どこかの端末で ☆ を外したサイト（ほかの端末の画面からも外してもらう）
    const removed = await removedSites(pool);
    return Response.json({
      configured: true,
      now: Date.now(),
      autoSave: await loadAutoSave(),
      autoToday: await autoCountToday(),
      saveTarget: reviveConfigured(),
      saver: await saverStatus(),
      relay: await relayToday().catch(() => null),
      removed: Object.keys(removed),
      sites: sites.rows.map((r) => ({ url: r.url, settings: r.settings ?? {}, intervalMin: r.interval_min, lastRun: r.last_run ? Math.round(Number(r.last_run)) : null, lastFound: r.last_found, lastNote: r.last_note })),
      items: items.rows.map((r) => ({ id: r.id, siteUrl: r.site_url, kind: r.kind, data: r.data, foundAt: Math.round(Number(r.found_at)) })),
    });
  } catch (err) {
    return Response.json({ configured: true, error: err instanceof Error ? err.message.slice(0, 200) : String(err) }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const denied = await guardApi(request, "/api/thumbs/patrol");
  if (denied) return denied;
  if (!dbConfigured()) return Response.json({ configured: false });
  let body: {
    run?: unknown;
    op?: unknown;
    site?: unknown;
    url?: unknown;
    sites?: unknown;
    intervalMin?: unknown;
    exclude?: unknown;
    gofileToken?: unknown;
    autoSave?: unknown;
    saver?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "リクエストの形式が正しくありません" }, { status: 400 });
  }
  try {
    const pool = await db();
    if (!pool) return Response.json({ configured: false });
    if (body.saver === "key" || body.saver === "rotate") return Response.json({ key: await saverKey(body.saver === "rotate") });
    // run: true は今すぐ全部、"due" は時刻になったものだけ（画面を開いている間は、画面が時刻を見て頼む）
    if (body.run === true || body.run === "due") return Response.json({ configured: true, ...(await runPatrol((maxDuration - 30) * 1000, body.run === true)) });

    const interval = typeof body.intervalMin === "number" && body.intervalMin >= 0 && body.intervalMin <= 1440 ? Math.round(body.intervalMin) : null;
    const settingsOf = (v: unknown) => JSON.stringify(v && typeof v === "object" ? v : {});
    const addSite = async (url: string, settings: unknown) => {
      await pool.query(
        `insert into thumbs_patrol_sites (url, settings, interval_min) values ($1, $2, $3)
         on conflict (url) do update set settings = excluded.settings, interval_min = excluded.interval_min`,
        [url, settingsOf(settings), interval ?? 0],
      );
    };

    // --- ☆ を 1 つ足す（外した記録があれば消す） ---
    if (body.op === "add") {
      const site = body.site as { url?: unknown; settings?: unknown } | undefined;
      if (!site || !isHttp(site.url)) return Response.json({ error: "URL が正しくありません" }, { status: 400 });
      const count = await pool.query<{ n: string }>("select count(*) as n from thumbs_patrol_sites where url <> $1", [site.url]);
      if (Number(count.rows[0]?.n ?? 0) >= MAX_SERVER_SITES) return Response.json({ error: "登録サイトがいっぱいです" }, { status: 409 });
      await addSite(site.url, site.settings);
      const removed = await removedSites(pool);
      if (removed[site.url]) {
        delete removed[site.url];
        await saveRemoved(pool, removed);
      }
      return Response.json({ configured: true, ok: true });
    }
    // --- ☆ を 1 つ外す（外した記録を残す。古い一覧を持つ端末から、また足されないように） ---
    if (body.op === "remove") {
      if (!isHttp(body.url)) return Response.json({ error: "URL が正しくありません" }, { status: 400 });
      await pool.query("delete from thumbs_patrol_sites where url = $1", [body.url]);
      // 外したサイトの、まだ画面に渡していない見つけたものも捨てる
      await pool.query("delete from thumbs_patrol_items where site_url = $1", [body.url]);
      const removed = await removedSites(pool);
      removed[body.url] = Date.now();
      await saveRemoved(pool, removed);
      return Response.json({ configured: true, ok: true });
    }

    // --- 古い画面からの一覧：足すだけ（消さない）。外した記録のあるサイトは足さない ---
    let added = 0;
    if (Array.isArray(body.sites)) {
      const removed = await removedSites(pool);
      const have = await pool.query<{ n: string }>("select count(*) as n from thumbs_patrol_sites");
      let room = MAX_SERVER_SITES - Number(have.rows[0]?.n ?? 0);
      for (const raw of body.sites.slice(0, 10)) {
        const site = raw as { url?: unknown; settings?: unknown } | null;
        if (!site || !isHttp(site.url) || removed[site.url]) continue;
        const exists = await pool.query("select 1 from thumbs_patrol_sites where url = $1", [site.url]);
        if (exists.rowCount) continue;
        if (room-- <= 0) break;
        await addSite(site.url, site.settings);
        added++;
      }
    }
    // --- 自動保存の設定 ---
    if (body.autoSave !== undefined) {
      const cfg = parseAutoSave(body.autoSave);
      await storeAutoSave(cfg);
      if (body.intervalMin === undefined && !Array.isArray(body.exclude) && !Array.isArray(body.sites)) return Response.json({ configured: true, autoSave: cfg });
    }
    // --- 巡回の間隔・除外リスト ---
    if (interval !== null) await pool.query("update thumbs_patrol_sites set interval_min = $1", [interval]);
    if (Array.isArray(body.exclude)) {
      const exclude = body.exclude.filter((r): r is string => typeof r === "string" && r.length < 300).slice(0, 200);
      // 巡回用の Gofile トークンは、ここでは上書きしない（利用者ごとに「🔑 Gofile の設定」から足す。/api/thumbs/gofile-tokens）
      await pool.query("insert into thumbs_patrol_meta (key, value) values ('exclude', $1) on conflict (key) do update set value = excluded.value", [JSON.stringify(exclude)]);
    }
    return Response.json({ configured: true, added, intervalMin: interval });
  } catch (err) {
    return Response.json({ configured: true, error: err instanceof Error ? err.message.slice(0, 200) : String(err) }, { status: 500 });
  }
}
