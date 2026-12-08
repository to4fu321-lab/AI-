/**
 * 無料の保存係（本人の Google アカウントで動かす Google Apps Script）のコード。
 * 画面でコピーして script.google.com に貼ってもらう。
 * 元のサイトから 16MB ずつ読んで、そのまま Google ドライブへ書く（Vercel のサーバーを通らない＝転送代 0 円）。
 * Vercel には「次は何を？」「保存できた」の小さな連絡だけをする
 */
const BODY = String.raw`
/**
 * サムネ収集の「無料の保存係」
 * 保存待ちの動画を、元のサイトから Google ドライブへ直接運びます（Vercel のサーバーを通らないので転送代がかかりません）。
 * 使い方：上の ▶ 実行 で「setup」を 1 回だけ実行して、許可してください。あとは 10 分ごとに自動で動きます。
 */
var APP = '__ORIGIN__/api/cron/thumbs-saver';
var KEY = '__KEY__';
var CHUNK = 16 * 1024 * 1024; // 1 回に運ぶ量（Apps Script が一度に受け取れるのは 50MB まで）
var RUN_MS = 5 * 60 * 1000;   // 1 回の実行は最大 6 分。余裕をみて 5 分で区切る

function setup() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('run').timeBased().everyMinutes(10).create();
  run();
  Logger.log('準備ができました。10 分ごとに自動で動きます。');
}

function run() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  var started = Date.now();
  try {
    while (Date.now() - started < RUN_MS - 60000) {
      var job = call_({ action: 'take' }).job;
      if (!job) break;
      save_(job, started);
    }
  } finally {
    lock.releaseLock();
  }
}

function call_(body) {
  body.key = KEY;
  var r = UrlFetchApp.fetch(APP, { method: 'post', contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true });
  var j = {};
  try { j = JSON.parse(r.getContentText()); } catch (e) {}
  if (r.getResponseCode() !== 200) throw new Error('アプリ: ' + (j.error || ('HTTP ' + r.getResponseCode())));
  return j;
}

function header_(h, name) {
  for (var k in h) if (k.toLowerCase() === name) return h[k];
  return null;
}

function fail_(job, error, blocked) {
  try { call_({ action: 'fail', fp: job.fp, error: error, blocked: blocked }); } catch (e) {}
}

function save_(job, started) {
  var offset = 0, total = 0, up = null;
  try {
    for (;;) {
      if (Date.now() - started > RUN_MS) return fail_(job, '時間切れ（次の回にやり直します）', false);
      var end = total ? Math.min(offset + CHUNK, total) - 1 : offset + CHUNK - 1;
      var h = {};
      for (var k in job.headers) h[k] = job.headers[k];
      h.Range = 'bytes=' + offset + '-' + end;
      var r = UrlFetchApp.fetch(job.src, { headers: h, muteHttpExceptions: true, followRedirects: true });
      var code = r.getResponseCode();
      if (code === 401 || code === 403 || code === 429 || code === 451) return fail_(job, '元のサイトが断りました（HTTP ' + code + '）', true);
      if (code !== 206 && !(code === 200 && offset === 0)) return fail_(job, '元のサイトがエラーを返しました（HTTP ' + code + '）', code < 500);
      var bytes = r.getContent();
      if (!bytes.length) return fail_(job, '空の返事でした', false);
      if (!total) {
        var cr = header_(r.getAllHeaders(), 'content-range');
        total = cr ? Number(String(cr).split('/')[1]) : (code === 200 ? bytes.length : 0);
        if (!(total > 0)) return fail_(job, '大きさがわかりませんでした', true);
        if (total > job.maxBytes) return fail_(job, '大きすぎるため保存しません', false);
        if (code === 200 && bytes.length < total) return fail_(job, '途中から読めないサイトでした', true);
        up = call_({ action: 'begin', fp: job.fp, head: Utilities.base64Encode(bytes.slice(0, 512)), total: total });
        if (up.error) return; // アプリの側で記録済み
      }
      var last = offset + bytes.length >= total;
      if (!last && bytes.length % (256 * 1024) !== 0) return fail_(job, '読めた量が半端でした', true);
      var put = UrlFetchApp.fetch(up.session, {
        method: 'put',
        contentType: 'application/octet-stream',
        headers: { Authorization: 'Bearer ' + up.auth, 'Content-Range': 'bytes ' + offset + '-' + (offset + bytes.length - 1) + '/' + total },
        payload: bytes,
        muteHttpExceptions: true,
      });
      var pc = put.getResponseCode();
      offset += bytes.length;
      if (pc === 308 && !last) continue;
      if (pc === 200 || pc === 201) {
        var file = JSON.parse(put.getContentText());
        call_({ action: 'done', fp: job.fp, fileId: file.id, size: Number(file.size || total), type: up.type });
        return;
      }
      return fail_(job, 'Google ドライブへの保存に失敗しました（HTTP ' + pc + '）', false);
    }
  } catch (e) {
    fail_(job, String((e && e.message) || e).slice(0, 300), false);
  }
}
`;

export function appsScriptCode(appOrigin: string, key: string): string {
  return BODY.replace("__ORIGIN__", appOrigin.replace(/'/g, "")).replace("__KEY__", key.replace(/'/g, "")).trim() + "\n";
}
