import { beginJob, checkSaverKey, failJob, finishJob, takeJob } from "@/lib/thumbs/saver";

/**
 * 無料の保存係（本人の Google Apps Script）が呼ぶ窓口。
 * 画面のパスワード（/api/thumbs の鍵）の外に置き、代わりに保存係の合言葉（key）で守る。
 * ここを通るのは「何を・どこへ」の小さな JSON だけで、動画そのものは通らない（Vercel の転送代がかからない）
 *   POST { key, action: "take" } → { job: { fp, src, headers, maxBytes } | null }
 *   POST { key, action: "begin", fp, head（先頭 512 バイトの base64）, total } → { session, auth, type } | { error }
 *   POST { key, action: "done", fp, fileId, size, type }
 *   POST { key, action: "fail", fp, error, blocked }
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const str = (v: unknown, max = 300) => (typeof v === "string" && v.length > 0 && v.length <= max ? v : null);

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "形式が正しくありません" }, { status: 400 });
  }
  if (!(await checkSaverKey(body.key))) return Response.json({ error: "合言葉が違います（アプリの画面で、新しいコードをコピーし直してください）" }, { status: 401 });
  try {
    const fp = str(body.fp, 200);
    switch (body.action) {
      case "take":
        return Response.json({ job: await takeJob() });
      case "begin": {
        const head = str(body.head, 4000);
        const total = Number(body.total);
        if (!fp || !head) break;
        return Response.json(await beginJob(fp, head, total));
      }
      case "done": {
        const fileId = str(body.fileId, 200);
        const type = str(body.type, 100);
        const size = Number(body.size);
        if (!fp || !fileId || !type || !(size > 0)) break;
        await finishJob(fp, fileId, size, type);
        return Response.json({ ok: true });
      }
      case "fail":
        if (!fp) break;
        await failJob(fp, str(body.error, 500) ?? "保存できませんでした", body.blocked === true);
        return Response.json({ ok: true });
    }
    return Response.json({ error: "形式が正しくありません" }, { status: 400 });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message.slice(0, 200) : String(err) }, { status: 500 });
  }
}
