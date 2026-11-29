import { serviceDomain } from "./parse";

/**
 * アドレス変更の確認メールから、AI 秘書に渡す値（数字のコードか、確認のリンク 1 本）だけを抜き出す。
 * 通信もデータベースも使わない。
 *
 * 本文そのものは、AI 秘書に渡さない：メールの本文は外の人が自由に書いた文で、AI 秘書への指示が仕込まれているかもしれない。
 * 渡すのは、ここで形を確かめて抜き出した値だけ。はっきり 1 つに決まらないときは渡さず、利用者に自分で開いてもらう
 */

/**
 * コードやリンクを AI 秘書に渡さないサービス（届いたことだけ知らせ、利用者が自分で開く）：
 * お金を扱う所・役所と、ほかのサービスの鍵になるアカウント（ここを取られると、ほかも全部取られる）
 */
const RESTRICTED_DOMAINS = new Set([
  // ほかのサービスの鍵になるアカウント・メールそのもの
  "google.com", "gmail.com", "apple.com", "icloud.com", "me.com", "microsoft.com", "live.com", "outlook.com", "hotmail.com", "line.me", "yahoo.co.jp", "yahoo.com", "facebook.com", "instagram.com", "x.com", "twitter.com",
  "github.com", "gitlab.com", "okta.com", "auth0.com", "1password.com", "bitwarden.com", "lastpass.com", "dropbox.com", "slack.com", "discord.com", "cloudflare.com", "onamae.com", "proton.me", "nifty.com", "ocn.ne.jp", "biglobe.ne.jp", "so-net.ne.jp",
  // お金
  "rakuten.co.jp", "paypal.com", "mercari.com", "mercari.jp", "stripe.com", "wise.com", "revolut.com", "aexp.com", "vpass.ne.jp", "matsui.co.jp", "binance.com", "auone.jp",
  // 携帯の契約
  "docomo.ne.jp", "nttdocomo.co.jp", "au.com", "kddi.com", "softbank.jp", "softbank.ne.jp",
  // たくさんの会社が同じドメインを分け合っている所（どの会社のメールかを、ドメインでは見分けられない）
  "zendesk.com", "shopify.com", "atlassian.net", "freshdesk.com", "substack.com", "wordpress.com", "tumblr.com", "salesforce.com", "onmicrosoft.com", "sharepoint.com",
  "kintone.com", "cybozu.com", "stores.jp", "thebase.in", "booth.pm", "fc2.com", "peatix.com", "typeform.com", "lolipop.jp", "amazonses.com", "sendgrid.net", "mailchimp.com", "hubspot.com", "intercom.io",
]);
// お金にかかわる言葉が、ドメインのどこかに入っている所（広めに取る。まちがって入っても、本人が自分で開くだけで済む）
const RESTRICTED_WORDS = /bank|ginko|shinkin|card|pay|coin|crypto|wallet|kabu|shoken|nikko|securit|money|loan|hoken|insur|nenkin|suica|smbc|mufg|mizuho|japanpost|resona|monex|nomura|jcb|visa|mastercard|amex|saison|epos|aeon|orico|jaccs|bitflyer/;

export function isRestricted(domain: string): boolean {
  const d = domain.toLowerCase();
  // 英数字以外の文字が入ったドメイン（見た目を似せた文字など）は、渡さない側に倒す
  if (!/^[a-z0-9.-]+$/.test(d) || d.split(".").some((l) => l.startsWith("xn--"))) return true;
  if (RESTRICTED_DOMAINS.has(d) || /^amazon\./.test(d)) return true;
  // 役所（国・自治体）
  if (/\.(?:go|lg)\.jp$/.test(d) || /(?:^|\.)(?:city|pref|town|vill|metro)\.[a-z-]+\.jp$/.test(d) || /\.gov(?:\.[a-z]{2})?$/.test(d)) return true;
  const label = d.split(".")[0];
  return RESTRICTED_WORDS.test(d) || /(?:sec|fx)$/.test(label);
}

// パスワードの再設定・アカウントの復旧にかかわるメール。件名でも本文でも、当てはまれば渡さない
const RESET_WORDS =
  /パスワード.{0,12}(?:再設定|リセット|再発行|再登録|変更|忘れ|初期化)|仮パスワード|再設定.{0,6}(?:手続|リンク|URL|案内)|アカウント.{0,6}(?:復旧|回復|復元)|ログイン情報.{0,6}再設定|reset (?:your |the )?(?:password|passcode|account)|password reset|forgot(?:ten)? (?:your )?password|recover (?:your )?(?:account|password)|account recovery|temporary password/i;
// メールアドレスの変更・確認のメール。リンクを渡すのは、これに当てはまるメールだけ
const EMAIL_CHANGE_WORDS =
  /メール\s*アドレス.{0,10}(?:変更|確認|認証|登録|更新)|(?:変更|確認|認証).{0,10}メール\s*アドレス|e-?mail (?:address )?(?:change|update|verification|confirmation)|(?:verify|confirm|change|update|validate) (?:your )?(?:new )?e-?mail|new e-?mail address/i;
// ログインの許可・端末の承認にかかわるメール。こういうメールのリンクは渡さない（押すと、よその端末のログインを許してしまう）
const SIGNIN_WORDS = /ログイン.{0,8}(?:許可|承認|リンク|用の?URL)|サインイン.{0,8}(?:許可|承認|リンク)|端末.{0,8}(?:承認|許可|認証)|(?:sign|log) ?in (?:link|request|attempt)|magic link|approve (?:this )?(?:sign|log)|new device|authorize (?:this )?device/i;

/** そのメールから、何を渡してよいか。reset＝何も渡さない／link＝リンクを渡してよい（コードは、reset でなければ渡してよい） */
export function relayPolicy(subject: string, body: string): { reset: boolean; link: boolean } {
  const text = `${subject}\n${body.slice(0, 20_000)}`;
  const reset = RESET_WORDS.test(text);
  return { reset, link: !reset && EMAIL_CHANGE_WORDS.test(text) && !SIGNIN_WORDS.test(text) };
}

const toHalf = (s: string) => s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
const CODE_WORD = /(?:認証|確認|検証|ワンタイム|セキュリティ|承認)\s*(?:コード|番号|キー)|コード|パスコード|verification code|security code|confirmation code|one[- ]time|passcode|\bcode\b|\bOTP\b/i;

/** 本文から、数字のコード（4〜8 桁）を 1 つ抜き出す。見つからない・複数あって決まらないときは null */
export function extractCode(body: string): string | null {
  const lines = toHalf(body).split(/\r?\n/).slice(0, 400);
  const found = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    if (!CODE_WORD.test(lines[i])) continue;
    // コードの言葉がある行と、その次の 2 行を見る
    for (const line of lines.slice(i, i + 3)) {
      for (const m of line.matchAll(/(?<![\w./:-])(\d(?:[ -]?\d){3,7})(?![\w/-]|\.\d|\s*(?:年|月|日|時|分|秒|円|個|件|通|回|点|名|%|％))/g)) {
        const digits = m[1].replace(/[ -]/g, "");
        if (digits.length >= 4 && digits.length <= 8) found.add(digits);
      }
    }
  }
  return found.size === 1 ? [...found][0] : null;
}

const LINK_GOOD = /verif|confirm|activat|validat|token|auth|e-?mail|change|update|kakunin|ninsho|henko|certif|register|signup|approve/i;
const LINK_BAD = /unsubscribe|optout|opt-out|privacy|terms|policy|help|support|faq|contact|inquiry|store|download|campaign|news|haishin|teishi/i;

/** 本文から、そのサービスのドメインの確認リンクを 1 本抜き出す。見つからない・複数あって決まらないときは null */
export function extractLink(body: string, domain: string): string | null {
  const candidates = new Set<string>();
  for (const m of body.matchAll(/https:\/\/[^\s"'<>）」】\]]+/g)) {
    const raw = m[0].replace(/[.,;:!?。、）)]+$/, "").replace(/&amp;/g, "&");
    if (raw.length > 2000) continue;
    try {
      const u = new URL(raw);
      if (u.protocol !== "https:" || u.username || u.password || u.port) continue;
      // そのサービス自身のドメインのリンクだけ（配信の会社など、よそのドメインを経由するリンクは渡さない）
      if (serviceDomain(`x@${u.hostname}`) !== domain) continue;
      const rest = u.pathname + u.search;
      if (LINK_BAD.test(rest)) continue;
      if (LINK_GOOD.test(rest) || /[A-Za-z0-9_-]{20,}/.test(rest)) candidates.add(u.toString());
    } catch {
      // URL でないものは飛ばす
    }
  }
  return candidates.size === 1 ? [...candidates][0] : null;
}

interface Part {
  mimeType?: string;
  body?: { data?: string; size?: number };
  parts?: Part[];
}

const MAX_BODY = 200_000;

/** Gmail のメールの中身から、文字の本文を取り出す（HTML は、リンクを残して文字に直す。添付は見ない） */
export function bodyText(payload: Part | undefined): string {
  const plain: string[] = [];
  const html: string[] = [];
  const walk = (p: Part | undefined, depth: number) => {
    if (!p || depth > 8) return;
    const type = (p.mimeType ?? "").toLowerCase();
    if (p.body?.data && (type === "text/plain" || type === "text/html") && (p.body.size ?? 0) <= MAX_BODY) {
      const text = Buffer.from(p.body.data, "base64url").toString("utf8");
      (type === "text/plain" ? plain : html).push(text);
    }
    for (const c of p.parts ?? []) walk(c, depth + 1);
  };
  walk(payload, 0);
  const fromHtml = html
    .join("\n")
    .replace(/<(?:script|style)[\s\S]*?<\/(?:script|style)>/gi, " ")
    // リンクの行き先を、文字として残す
    .replace(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>/gi, " $1 ")
    .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h\d)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
  return `${plain.join("\n")}\n${fromHtml}`.slice(0, MAX_BODY);
}
