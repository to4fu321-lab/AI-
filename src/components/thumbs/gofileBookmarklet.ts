import { FILE_SHARE_RE } from "@/lib/thumbs/filehost";

/**
 * gofile.io で押すと、そのブラウザの Gofile のトークン（ゲスト、またはログイン中のアカウント）を、このアプリに渡すブックマークレット。
 *
 * Gofile はトークンをしまう場所を変えることがあるので、決め打ちせずに広く探す：
 *   - Cookie（名前に token・account を含むもの）
 *   - ブラウザの保存場所（localStorage・sessionStorage）。値が JSON なら中まで
 *   - ページの中のデータ（window.appdata など）
 * それでも見つからなければ、My Profile の「API token」のコピーボタンでコピーしたものを貼り付けてもらう。
 * トークンはアドレスの「#」より後ろで渡すので、サーバーには送られない（受け取ったらすぐアドレスから消す）。
 */
const BODY = String.raw`(function(o){
if(!/(^|\.)gofile\.io$/.test(location.hostname)){alert('gofile.io のページを開いてから押してください');return;}
var ok=/^[A-Za-z0-9]{20,128}$/,t=null;
function scan(k,v,d){
  if(t||d>5||v==null)return;
  if(typeof v==='string'){
    if(ok.test(v)&&/token|account/i.test(k)){t=v;return;}
    var c=v.charAt(0);
    if(c==='{'||c==='['){try{scan(k,JSON.parse(v),d+1);}catch(e){}}
    return;
  }
  if(typeof v==='object'){try{for(var x in v){scan(x,v[x],d+1);if(t)return;}}catch(e){}}
}
document.cookie.split(';').forEach(function(p){var i=p.indexOf('=');if(i>0){var v=p.slice(i+1);try{v=decodeURIComponent(v);}catch(e){}scan(p.slice(0,i).trim(),v,0);}});
[window.localStorage,window.sessionStorage].forEach(function(s){try{for(var i=0;i<s.length;i++){var k=s.key(i);scan(k,s.getItem(k),0);}}catch(e){}});
['appdata','appData','gofile','__NEXT_DATA__'].forEach(function(n){try{scan(n,window[n],0);}catch(e){}});
if(!t){
  var p=prompt('トークンを自動では見つけられませんでした。\nGofile の「My Profile」の「API token」の横のコピーボタンを押してから、ここに貼り付けてください');
  if(p===null)return;
  t=String(p).trim();
}
if(!/^[A-Za-z0-9]{10,128}$/.test(t)){alert('トークンの形が正しくありません（英数字だけのはずです）');return;}
location.href=o+'/thumbs#gofile-token='+t;
})`;

export function gofileTokenBookmarklet(appOrigin: string): string {
  // ブックマークの URL に入れるので、改行と余分な空白を詰める
  const code = BODY.replace(/\n\s*/g, "");
  return `javascript:${code}(${JSON.stringify(appOrigin)});`;
}

/**
 * X の検索結果（ログインしている本人のブラウザ）で押すと、Gofile のリンクを集め始めるブックマークレット。
 *
 * 画面は自分で動かす（自動では動かさない）。自動で画面を動かし続けると、X に「人間かどうかの確認」を出され、
 * アカウントが制限されるおそれがあるため。集めている間は、画面の上に件数と「送る」ボタンが出る。
 * 指で下へスクロールすると、画面に出てきた投稿から拾い続ける。「送る」か、もう一度ブックマークを押すと、このアプリへ渡す。
 *
 * X の画面で Gofile の番号が見えないことが多いので、3 つの方法で集める：
 *   1. 画面の文字。全角・「gofile . io」のような崩した書き方・見えない文字も直してから探す
 *   2. X の画面の部品が持っている投稿のデータ（React の中身）。リンクの本当の行き先（expanded_url）が入っている。
 *      投稿の最後の URL はカード（題名と画像）になって文から消え、カードのリンクも短縮リンク（t.co）になるため、画面の文字には出ない
 *   3. それでも番号がわからない投稿の短縮リンク（t.co/記号）。アプリのサーバーが行き先を調べる（X のアカウントは使わない）
 * Gofile のほか、ほかの置き場（ギガファイル便・firestorage・Smash・catbox・pixeldrain・Google ドライブなど）の共有リンクも集める。
 * 番号・リンクはアドレスの「#」より後ろで渡す（サーバーには送られない）
 */
const X_BODY = String.raw`(function(o){
if(!/(^|\.)(x|twitter)\.com$/.test(location.hostname)){alert('X（x.com）の検索結果を開いてから押してください');return;}
if(window.__thumbsGofile){window.__thumbsGofile.send();return;}
var ids={},n=0,shares={},ns=0,tco={},nt=0,posts={},np=0,done={},timer=null,vids={},nv=0;
var q='';try{q=new URLSearchParams(location.search).get('q')||'';}catch(e){}
var vmode=/filter:(native_video|videos|media)/i.test(q);
var box=document.createElement('div');
box.style.cssText='position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:2147483647;background:#0ea5e9;color:#fff;font:bold 13px sans-serif;padding:8px 8px 8px 14px;border-radius:999px;box-shadow:0 4px 16px rgba(0,0,0,.3);display:flex;align-items:center;gap:8px;max-width:94vw';
var label=document.createElement('span');
var go=document.createElement('button');go.textContent='送る ▶';
go.style.cssText='background:#fff;color:#0369a1;border:0;border-radius:999px;padding:6px 12px;font:bold 13px sans-serif;cursor:pointer';
var no=document.createElement('button');no.textContent='×';no.setAttribute('aria-label','やめる');
no.style.cssText='background:transparent;color:#fff;border:0;padding:6px 8px;font:bold 16px sans-serif;cursor:pointer';
box.appendChild(label);box.appendChild(go);box.appendChild(no);
document.body.appendChild(box);
var strict=/gofile\.io\/d\/([A-Za-z0-9_-]{4,40})(?![A-Za-z0-9_-]|…|\.\.\.)/gi;
var loose=/gofile\s*(?:[.。・]|\[\s*\.\s*\]|\(\s*\.\s*\)|\s+dot\s+)?\s*io\s*(?:\/|›)\s*d\s*(?:\/|›)\s*([A-Za-z0-9_-]{4,40})(?![A-Za-z0-9_-]|\.\.\.)/gi;
var sre=new RegExp(__SHARE_RE__,'gi');
var hostRe=/gofile|gigafile|firestorage|fromsmash|storage\.to|yourimageshare|catbox|pixeldrain|drive\.google|dropbox/i;
function share(t){
  var hit=false,m;sre.lastIndex=0;
  while((m=sre.exec(t))){
    var after=t.charAt(m.index+m[0].length);
    if(after==='…'||t.substr(m.index+m[0].length,3)==='...')continue;
    var u=m[0].replace(/[.,)]+$/,'');
    if(!shares[u]&&ns<200){shares[u]=1;ns++;}
    hit=true;
  }
  return hit;
}
function add(id){if(/^x+$/i.test(id)||/^(here|link|example|code|id|url)$/i.test(id))return false;if(!ids[id]){ids[id]=1;n++;}return true;}
function find(t){
  var hit=false,m;t=String(t).replace(/\\\//g,'/');
  strict.lastIndex=0;while((m=strict.exec(t)))hit=add(m[1])||hit;
  if(hostRe.test(t))hit=share(t)||hit;
  if(/gofile|ｇｏｆｉｌｅ/i.test(t)){
    var p=t.replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g,'');try{p=p.normalize('NFKC');}catch(e){}
    loose.lastIndex=0;while((m=loose.exec(p)))hit=add(m[1])||hit;
  }
  return hit;
}
function fiberData(el){
  var k=Object.keys(el).filter(function(x){return x.indexOf('__reactFiber$')===0||x.indexOf('__reactInternalInstance$')===0;})[0];
  var f=k&&el[k],out='',seen=new Set(),budget=2500;
  function walk(v,d){
    if(budget--<=0||v==null||d>7)return;
    if(typeof v==='string'){if(hostRe.test(v))out+=' '+v;return;}
    if(typeof v!=='object'||v.nodeType||v.$$typeof)return;
    if(seen.has(v))return;seen.add(v);
    try{for(var x in v){if(x==='_owner'||x==='children'&&d>2)continue;walk(v[x],d+1);}}catch(e){}
  }
  for(var i=0;f&&i<25;i++,f=f.return){if(f.memoizedProps)walk(f.memoizedProps,0);}
  return out;
}
function grab(){
  find((document.body.innerText||'')+' ');
  document.querySelectorAll('article').forEach(function(a){
    var link=a.querySelector('a[href*="/status/"] time');
    var pid=(link&&link.parentNode&&link.parentNode.getAttribute('href'))||'';
    if(pid&&!posts[pid]){posts[pid]=1;np++;}
    if(vmode&&pid&&a.querySelector('video,[data-testid="videoPlayer"],[data-testid="videoComponent"]')){var vm=/\/status\/(\d{8,20})/.exec(pid);if(vm&&!vids[vm[1]]){vids[vm[1]]=1;nv++;}}
    if(vmode)return;
    if(pid&&(done[pid]||0)>=4)return;
    done[pid]=(done[pid]||0)+1;
    var text='';a.querySelectorAll('a[href],[title]').forEach(function(x){text+=' '+(x.getAttribute('title')||'')+' '+(x.getAttribute('href')||'')+' '+(x.textContent||'');});
    var got=find(text+' '+(a.innerText||''));
    if(!got){try{got=find(fiberData(a));}catch(e){}}
    if(got&&pid)done[pid]=9;
    if(!got){
      a.querySelectorAll('a[href^="https://t.co/"]').forEach(function(x){var c=/t\.co\/([A-Za-z0-9]{6,15})/.exec(x.getAttribute('href'));if(c&&!tco[c[1]]&&nt<300){tco[c[1]]=1;nt++;}});
    }
  });
}
function show(){
  if(vmode){label.textContent='🎬 動画の投稿 '+nv+' 件（投稿 '+np+' 件）下へスクロールしてください';return;}
  label.textContent='🔎 Gofile '+n+' 件'+(ns?'＋置き場 '+ns+' 件':'')+(nt?'＋短縮 '+nt+' 件':'')+'（投稿 '+np+' 件）下へスクロールしてください';
}
function later(){if(timer)return;timer=setTimeout(function(){timer=null;try{grab();}catch(e){}show();},1000);}
var watch=new MutationObserver(later);
function stop(){window.removeEventListener('scroll',later);watch.disconnect();clearTimeout(timer);box.remove();delete window.__thumbsGofile;}
function send(){
  try{grab();}catch(e){}
  stop();
  if(vmode){
    var vl=Object.keys(vids);
    if(!vl.length){alert('動画の投稿が見つかりませんでした（検索結果が表示されてから、もう一度押してください）');return;}
    location.href=o+'/thumbs#x-videos='+vl.slice(0,400).join(',')+'&v=3&from='+encodeURIComponent(location.href.slice(0,500));
    return;
  }
  var list=Object.keys(ids),codes=Object.keys(tco),sl=Object.keys(shares);
  if(!list.length&&!codes.length&&!sl.length){alert('Gofile・ファイル置き場のリンクが見つかりませんでした（検索結果が表示されてから、もう一度押してください）');return;}
  location.href=o+'/thumbs#gofile-ids='+list.slice(0,300).join(',')+'&tco='+codes.slice(0,300).join(',')+'&shares='+encodeURIComponent(sl.slice(0,200).join(' '))+'&v=4&from='+encodeURIComponent(location.href.slice(0,500));
}
go.onclick=send;
no.onclick=stop;
window.__thumbsGofile={send:send};
window.addEventListener('scroll',later,{passive:true});
watch.observe(document.body,{childList:true,subtree:true});
grab();show();
})`;

export function xGofileBookmarklet(appOrigin: string): string {
  const body = X_BODY.replace(/\n\s*/g, "").replace("__SHARE_RE__", () => JSON.stringify(FILE_SHARE_RE.source));
  return `javascript:${body}(${JSON.stringify(appOrigin)});`;
}

/**
 * X の検索：動画（X に直接上げられた動画）の付いた投稿。word は検索する言葉（空なら動画の投稿すべて）。
 * hours：何時間以内か（0 なら期間を決めない）。latest：新しい順（false なら話題の順）
 */
export function xVideoSearchUrl(word: string, hours: number, latest: boolean): string {
  const q = [word.trim(), "filter:native_video", hours ? `within_time:${hours}h` : ""].filter(Boolean).join(" ");
  return `https://x.com/search?q=${encodeURIComponent(q)}&src=typed_query${latest ? "&f=live" : "&f=top"}`;
}

/**
 * どのサイトでも使える「ページを集めて送る」ブックマークレット。
 * 押すと画面の上に帯（集めた数と「送る ▶」）が出る。自分の指でスクロールすると、出てきたリンク・サムネイル・動画を集め続ける
 * （無限スクロールで古い部分が消えるページでも、見えた分は覚えておく）。
 * 「人間かどうかの確認」が出るサイトでも、本人のブラウザで確認を通ってから使えば読める（このアプリのサーバーは、そのサイトを読みに行かない）。
 * 「送る」で、このアプリを開いて、ページの中身と集めたものを渡す
 */
const PAGE_BODY = String.raw`(function(o){
if(window.__thumbsPage){window.__thumbsPage.send();return;}
var seen={},parts=[],n=0,timer=null;
var box=document.createElement('div');
box.style.cssText='position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:2147483647;background:#d946ef;color:#fff;font:bold 13px sans-serif;padding:8px 8px 8px 14px;border-radius:999px;box-shadow:0 4px 16px rgba(0,0,0,.3);display:flex;align-items:center;gap:8px;max-width:94vw';
var label=document.createElement('span');
var go=document.createElement('button');go.textContent='送る ▶';
go.style.cssText='background:#fff;color:#a21caf;border:0;border-radius:999px;padding:6px 12px;font:bold 13px sans-serif;cursor:pointer';
var no=document.createElement('button');no.textContent='×';no.setAttribute('aria-label','やめる');
no.style.cssText='background:transparent;color:#fff;border:0;padding:6px 8px;font:bold 16px sans-serif;cursor:pointer';
box.appendChild(label);box.appendChild(go);box.appendChild(no);
document.body.appendChild(box);
function abs(u){try{return new URL(u,location.href).href;}catch(e){return '';}}
function esc(x){return String(x).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;');}
function add(key,html){if(seen[key]||n>=6000)return;seen[key]=1;parts.push(html);n++;}
function src(el){return el.currentSrc||el.getAttribute('src')||el.getAttribute('data-src')||el.getAttribute('data-original')||'';}
function grab(){
  document.querySelectorAll('a[href]').forEach(function(a){
    if(box.contains(a))return;
    var h=abs(a.getAttribute('href'));if(!/^https?:/.test(h))return;
    var img=a.querySelector('img'),t=img?abs(src(img)):'';
    add('a'+h,'<a href="'+esc(h)+'" title="'+esc((a.getAttribute('title')||a.innerText||'').slice(0,150))+'">'+(t?'<img src="'+esc(t)+'">':'')+'</a>');
  });
  document.querySelectorAll('video,video source').forEach(function(v){
    var s=src(v);if(!s||/^blob:/.test(s))return;s=abs(s);
    var p=v.getAttribute&&v.getAttribute('poster');
    add('v'+s,'<video src="'+esc(s)+'"'+(p?' poster="'+esc(abs(p))+'"':'')+'></video>');
  });
  document.querySelectorAll('iframe[src]').forEach(function(f){var s=abs(f.getAttribute('src'));if(/^https?:/.test(s))add('f'+s,'<iframe src="'+esc(s)+'"></iframe>');});
  document.querySelectorAll('img').forEach(function(i){var s=abs(src(i));if(/^https?:/.test(s)&&(i.naturalWidth||i.width||0)>=120)add('i'+s,'<img src="'+esc(s)+'">');});
}
function show(){label.textContent='📥 '+n+' 件を集めました・下へスクロールしてください';}
function later(){if(timer)return;timer=setTimeout(function(){timer=null;try{grab();}catch(e){}show();},800);}
var watch=new MutationObserver(later);
function stop(){window.removeEventListener('scroll',later);watch.disconnect();clearTimeout(timer);box.remove();delete window.__thumbsPage;}
function send(){
  try{grab();}catch(e){}
  var w=window.open(o+'/thumbs#import');
  if(!w){alert('ポップアップを許可してください（許可してから、もう一度「送る」を押してください）');return;}
  stop();
  var h=document.documentElement.outerHTML.slice(0,1500000)+'
<div id="thumbs-collected">'+parts.join('
').slice(0,1000000)+'</div>';
  var u=location.href;
  function f(e){if(e.origin===o&&e.data==='thumbs-ready'){w.postMessage({type:'thumbs-import',url:u,html:h},o);removeEventListener('message',f);}}
  addEventListener('message',f);
}
go.onclick=send;
no.onclick=stop;
window.__thumbsPage={send:send};
window.addEventListener('scroll',later,{passive:true});
watch.observe(document.body,{childList:true,subtree:true});
grab();show();
})`;

export function pageCollectBookmarklet(appOrigin: string): string {
  return `javascript:${PAGE_BODY.replace(/\n\s*/g, "")}(${JSON.stringify(appOrigin)});`;
}

/** X の検索で探せる置き場（画面に出す名前 → X の url: で指定するドメイン） */
export const X_SHARE_HOSTS: [string, string][] = [
  ["Gofile", "gofile.io"],
  ["ギガファイル便", "gigafile.nu"],
  ["firestorage", "firestorage.jp"],
  ["Smash", "fromsmash.com"],
  ["storage.to", "storage.to"],
  ["YourImageShare", "yourimageshare.com"],
  ["catbox", "catbox.moe"],
  ["pixeldrain", "pixeldrain.com"],
  ["Google ドライブ", "drive.google.com"],
  ["Dropbox", "dropbox.com"],
];

/**
 * X の検索：置き場のリンクを含む投稿を、新しい順に（hours 時間以内）。
 * host は X_SHARE_HOSTS の名前（"" ならすべての置き場）。word は一緒に探す言葉
 */
export function xGofileSearchUrl(hours: number, host = "Gofile", word = ""): string {
  const domains = X_SHARE_HOSTS.filter(([name]) => !host || name === host).map(([, d]) => `url:${d}`);
  const urls = domains.length > 1 ? `(${domains.join(" OR ")})` : (domains[0] ?? "url:gofile.io");
  const q = [word.trim(), urls, `within_time:${hours}h`].filter(Boolean).join(" ");
  return `https://x.com/search?q=${encodeURIComponent(q)}&src=typed_query&f=live`;
}
