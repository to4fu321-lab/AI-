import { saverActive } from "@/lib/thumbs/saver";
import { guardApi } from "@/lib/access/locks";
import { dbConfigured } from "@/lib/thumbs/db";
import { isPrint, listRevive, reservePrints, reviveConfigured, saveFound, setTarget, unwatchPrints, watchPrints, cancelAutoReserved } from "@/lib/thumbs/revive";

/**
 * 「復活したら保存」の窓口。
 * GET：見張っている動画と、その状態（見張り中・見つけた・保存済み・失敗）
 * POST：{ action: "watch", items: [{ fp, title, thumb, pageUrl }] } 見張りを始める
 *       { action: "unwatch", fps: [...] } 見張りをやめる（保存済みは残す）
 *       { action: "delete", fps: [...] } 保存した動画ごと消す
 *       { action: "save" } 見つけた動画を、今すぐ保存する（巡回を待たずに）
 *       { action: "reserve", items: [{ fp, src, pageUrl, referer, cookie, title, thumb, target }] } 今あるリンクから保存する予約（まとめて残す）
 *       { action: "target", fps: [...], target: "device" | null } 本体に保存したい印を付ける・外す
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: Request) {
  const denied = await guardApi(request, "/api/thumbs/revive");
  if (denied) return denied;
  const configured = dbConfigured() && reviveConfigured();
  if (!configured) return Response.json({ configured: false, rows: [] });
  try {
    return Response.json({ configured: true, rows: await listRevive() }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return Response.json({ configured: true, rows: [], error: err instanceof Error ? err.message.slice(0, 200) : String(err) }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const denied = await guardApi(request, "/api/thumbs/revive");
  if (denied) return denied;
  if (!dbConfigured() || !reviveConfigured()) {
    return Response.json({ error: "保存先（データベース・Blob）が設定されていません" }, { status: 400 });
  }
  let body: { action?: unknown; items?: unknown; fps?: unknown; target?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "リクエストの形式が正しくありません" }, { status: 400 });
  }
  const str = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : undefined);
  const fps = Array.isArray(body.fps) ? body.fps.filter(isPrint) : [];
  const targetOf = (v: unknown) => (v === "device" ? ("device" as const) : undefined);
  const url = (v: unknown) => (str(v, 4000)?.match(/^https?:\/\//) ? str(v, 4000) : undefined);
  try {
    if (body.action === "watch") {
      const items = (Array.isArray(body.items) ? body.items : [])
        .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
        .map((x) => ({
          fp: str(x.fp, 60) ?? "",
          title: typeof x.title === "string" ? x.title.slice(0, 300) : undefined,
          thumb: str(x.thumb, 2000)?.match(/^https?:\/\//) ? str(x.thumb, 2000) : undefined,
          pageUrl: str(x.pageUrl, 2000)?.match(/^https?:\/\//) ? str(x.pageUrl, 2000) : undefined,
          duration: typeof x.duration === "number" ? x.duration : undefined,
          target: targetOf(x.target),
        }))
        .filter((x) => isPrint(x.fp));
      return Response.json({ watched: await watchPrints(items) });
    }
    if (body.action === "reserve") {
      const items = (Array.isArray(body.items) ? body.items : [])
        .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
        .map((x) => ({
          fp: str(x.fp, 60) ?? "",
          src: url(x.src) ?? "",
          pageUrl: url(x.pageUrl),
          referer: url(x.referer),
          cookie: str(x.cookie, 4000),
          title: typeof x.title === "string" ? x.title.slice(0, 300) : undefined,
          thumb: str(x.thumb, 2000)?.match(/^https?:\/\//) ? str(x.thumb, 2000) : undefined,
          duration: typeof x.duration === "number" ? x.duration : undefined,
          target: targetOf(x.target),
        }))
        .filter((x) => isPrint(x.fp) && x.src);
      return Response.json({ reserved: await reservePrints(items) });
    }
    if (body.action === "target") return Response.json({ changed: await setTarget(fps, targetOf(body.target) ?? null) });
    if (body.action === "unwatch") return Response.json({ removed: await unwatchPrints(fps, false) });
    if (body.action === "cancelAuto") return Response.json({ removed: await cancelAutoReserved() });
    if (body.action === "delete") return Response.json({ removed: await unwatchPrints(fps, true) });
    if (body.action === "save") {
      // 🌙 自動保存の予約は、Vercel では運ばない（無料の保存係だけが運ぶ）
      // 無料の保存係（Google Apps Script）が動いていれば、そちらが運ぶ（Vercel は、そちらで読めなかったものだけ）
      const gasOnly = await saverActive().catch(() => false);
      return Response.json(await saveFound((maxDuration - 20) * 1000, { skipAuto: true, gasOnly }));
    }
    return Response.json({ error: "action が正しくありません" }, { status: 400 });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message.slice(0, 200) : String(err) }, { status: 500 });
  }
}
