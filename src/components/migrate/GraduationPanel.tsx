"use client";

import { QUIET_DAYS, type Graduation } from "@/lib/migrate/graduate";
import { day } from "./ui";

/** やめるまでの進み具合 */
export function GraduationPanel({ g }: { g: Graduation }) {
  const steps: [boolean, string][] = [
    ...(g.scanned ? [] : ([[false, "まだ、最後まで調べ終わっていません"]] as [boolean, string][])),
    [g.todo === 0, g.todo === 0 ? "頼っているサービスは、すべて仕分けました" : `頼っている（かもしれない）サービスが、あと ${g.todo} 件あります。AI 秘書と、移すか・要らないかを決めてください`],
    [g.leaking === 0, g.leaking === 0 ? "「変更できた」にしたサービスから、そのあと重要なメールは届いていません" : `「変更できた」にしたのに、まだ重要なメールが届いているサービスが ${g.leaking} 件あります`],
    [
      g.waitDays === 0,
      g.quietDays === null
        ? "重要なメールは、1 通も見つかっていません"
        : g.waitDays === 0
          ? `重要なメールが届かなくなって ${g.quietDays} 日たちました（目安は ${QUIET_DAYS} 日）`
          : `重要なメールが最後に届いたのは ${day(g.lastNeededAt)}（${g.quietDays} 日前）です。あと ${g.waitDays} 日、届かないことを確かめます`,
    ],
  ];
  return (
    <div className={`mt-2 rounded-xl p-3 text-xs ${g.ready ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100" : "bg-white text-neutral-700 dark:bg-neutral-900 dark:text-neutral-200"}`}>
      <p className="text-sm font-black">{g.ready ? "🎉 このアドレスは、やめて大丈夫です" : "まだ、やめないでください"}</p>
      <ul className="mt-1 space-y-1">
        {steps.map(([ok, text]) => (
          <li key={text}>{ok ? "✅" : "⬜"} {text}</li>
        ))}
      </ul>
      {g.ready && <p className="mt-1 text-neutral-600 dark:text-neutral-300">念のため、やめる前に、銀行・役所・家族との連絡など、メールが年に 1 回しか来ない大事な相手がいないか思い出してください。</p>}
    </div>
  );
}
