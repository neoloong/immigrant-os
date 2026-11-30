import { ownerFromRequest, unauthorized } from "../../../lib/auth";
import { loadPlan, loadProfile } from "../../../lib/workspace";
import { formatDate, itemSources, type PlanItem } from "../../../lib/rules";

// Deterministic assistant (UX audit 2026-11-29, spec D interim fixes):
// - the answer follows the question's language (Chinese in, Chinese out);
// - greetings get a greeting, not a plan dump;
// - a question that matches nothing explains what can be asked and offers
//   example questions generated from this profile's actual items, instead of
//   reading the first three plan items aloud;
// - sources come only from the items the answer is actually about;
// - the limitations line is attached to the first answer of a session only
//   (the client reports how many assistant replies came before).

const ZH_NEXT_STEP: Record<string, string> = {
  "universal-passport-expiry": "续期由护照签发机关办理，不归 USCIS 管；请先查签发机关官网的最新续期说明。",
  "f1-i94-end": "这是 I-94 上准入期的最后一天；如需更多时间，请尽早联系学校的 DSO。",
  "f1-program-end": "请向 DSO 确认项目结束日期，并询问 OPT 申请窗口与推荐截止时间。",
  "h1b-extension-planning": "这是按你保存的 I-94 日期提前六个月设的规划提醒；请尽早与雇主和律师沟通延期安排。",
  "h1b-i94-end": "请核对你最新的 I-94 记录与这个日期是否一致，有疑问时咨询合格律师。",
  "visitor-i94-end": "如需停留超过这个日期，USCIS 的指引是提交 Form I-539，在当前停留到期前申请。",
  "gc-visa-bulletin": "请打开本月的 Visa Bulletin，与你保存的优先日对照查看。",
  "gc-case-receipts": "把每个 USCIS 收据号加到 Cases 里，查状态时都在一处。",
  "lpr-card-expiry": "请到 USCIS 官网查看当前适用的表格说明，临近时咨询合格律师。",
  "lpr-n400-review": "请打开 USCIS 的 Form N-400 官方指引，对照居留与出行要求自查。",
  "ead-expiry": "请到 USCIS 官网按你的类别查看 Form I-765 的现行说明。",
};

const ZH_TITLE: Record<string, string> = {
  "universal-passport-expiry": "护照到期",
  "f1-i94-end": "I-94 准入期结束",
  "f1-program-end": "I-20 项目结束",
  "h1b-extension-planning": "I-94 延期规划提醒",
  "h1b-i94-end": "I-94 到期",
  "visitor-i94-end": "I-94 到期",
  "gc-visa-bulletin": "查看本月 Visa Bulletin",
  "gc-case-receipts": "登记 USCIS 收据",
  "lpr-card-expiry": "绿卡到期",
  "lpr-n400-review": "入籍资格审查",
  "ead-expiry": "工作许可（EAD）到期",
};

const EXAMPLES: { match: (item: PlanItem) => boolean; en: string; zh: string }[] = [
  { match: (i) => i.id.startsWith("universal-passport-expiry:"), en: "When does my passport expire?", zh: "我的护照什么时候到期？" },
  { match: (i) => i.id.includes("i94"), en: "When does my I-94 admission end?", zh: "我的 I-94 哪天到期？" },
  { match: (i) => i.id.startsWith("f1-program-end:"), en: "When does my I-20 program end?", zh: "我的 I-20 项目哪天结束？" },
  { match: (i) => i.id.startsWith("lpr-card-expiry:"), en: "When does my Green Card expire?", zh: "我的绿卡什么时候到期？" },
  { match: (i) => i.id.startsWith("ead-expiry:"), en: "When does my work permit expire?", zh: "我的工作许可什么时候到期？" },
  { match: (i) => i.id.startsWith("lpr-n400-review:"), en: "What should I review for naturalization?", zh: "入籍审查要看什么？" },
];

function ruleKey(item: PlanItem): string {
  return item.id.split(":")[0];
}

function zhDate(value: string): string {
  return new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }).format(
    new Date(`${value}T12:00:00Z`),
  );
}

function fact(item: PlanItem, zh: boolean): string {
  if (zh) {
    const title = ZH_TITLE[ruleKey(item)] ?? item.title;
    return item.dueDate ? `${title}：${zhDate(item.dueDate)}` : title;
  }
  return item.dueDate ? `${item.title} — ${formatDate(item.dueDate)}` : item.title;
}

function nextStep(item: PlanItem, zh: boolean): string {
  if (zh) return ZH_NEXT_STEP[ruleKey(item)] ?? item.description;
  return item.description;
}

function exampleQuestions(items: PlanItem[], zh: boolean): string[] {
  const out: string[] = [];
  for (const example of EXAMPLES) {
    if (items.some(example.match)) out.push(zh ? example.zh : example.en);
    if (out.length >= 3) break;
  }
  if (!out.length) out.push(zh ? "我接下来该做什么？" : "What should I do next?");
  return out;
}

export async function POST(request: Request) {
  const owner = await ownerFromRequest(request);
  if (!owner) return unauthorized();

  const queryProfileId = new URL(request.url).searchParams.get("profileId");

  try {
    const payload = (await request.json()) as { question?: string; profileId?: string; historyCount?: number };
    const question = String(payload.question ?? "").trim().slice(0, 600);
    if (!question) return Response.json({ error: "Ask a question first." }, { status: 400 });
    const historyCount = Number.isFinite(payload.historyCount) ? Math.max(0, Math.floor(payload.historyCount as number)) : 0;
    const profileId =
      queryProfileId?.trim() ||
      (typeof payload?.profileId === "string" && payload.profileId.trim()
        ? payload.profileId.trim()
        : null);
    const profile = await loadProfile(owner, profileId);
    if (!profile) {
      if (profileId) return Response.json({ error: "Profile not found." }, { status: 404 });
      return Response.json(
        { error: "Complete your profile before asking a personalized question." },
        { status: 400 },
      );
    }
    const plan = await loadPlan(owner, profile.id);
    if (!plan) {
      return Response.json(
        { error: "Complete your profile before asking a personalized question." },
        { status: 400 },
      );
    }

    const zh = /[㐀-鿿]/.test(question);
    const normalized = question.toLowerCase();
    const open = plan.items.filter((item) => !item.completed);
    const nearest = open
      .filter((item) => item.dueDate)
      .sort((a, b) => (a.dueDate as string).localeCompare(b.dueDate as string))[0];

    let answer: string;
    let relevant: PlanItem[] = [];
    let suggestions: string[] | undefined;

    const isGreeting =
      /^(ni\s*hao|nin\s*hao|你好|您好|哈喽|哈啰|嗨|hello|hi|hey|谢谢|多谢|感谢|thanks|thank you)/i.test(question) &&
      question.length <= 24;

    if (isGreeting) {
      relevant = nearest ? [nearest] : [];
      answer = zh
        ? `你好！我只能根据你保存的日期和清单回答。${nearest ? `你最近的一项是${fact(nearest, true)}。${nextStep(nearest, true)}` : "你可以问我任何已保存日期的问题。"}`
        : `Hello! I answer from the dates and checklist you saved.${nearest ? ` Your nearest dated item: ${fact(nearest, false)}. ${nextStep(nearest, false)}` : " Ask me about any date you saved."}`;
      suggestions = exampleQuestions(open, zh);
    } else if (/missing|document|upload|缺|材料|文件|少了/.test(normalized)) {
      relevant = [];
      answer = plan.missingFields.length
        ? zh
          ? `还差这些信息，我暂时算不准：${plan.missingFields.join("、")}。保存后我会重新计算你的计划。`
          : `I cannot calculate that reliably yet. Add: ${plan.missingFields.join(", ")}. I will recalculate the plan after you save the profile.`
        : zh
          ? `你保存的${plan.stageLabel}档案，做现有检查需要的字段都齐了。需要策略或法律判断的问题，请咨询 DSO、雇主律师或移民律师。`
          : `Your ${plan.stageLabel} profile has the fields needed for the supported checks. This assistant only answers from the deterministic plan today; questions requiring strategy or legal judgment should go to a DSO, employer counsel, or immigration attorney.`;
    } else {
      if (/passport|护照/.test(normalized)) relevant = open.filter((item) => item.id.startsWith("universal-passport-expiry:"));
      else if (/citizen|n-?400|naturaliz|入籍|公民/.test(normalized)) relevant = open.filter((item) => item.id.includes("n400"));
      else if (/green card|i-?90|renew|绿卡|换卡/.test(normalized)) {
        relevant = open.filter((item) => /^(?:gc-visa-bulletin|gc-case-receipts|lpr-card-expiry):/.test(item.id));
      } else if (/opt|stem|ead|工签|工作许可/.test(normalized)) {
        relevant = open.filter((item) => /^(?:f1-program-end|f1-i94-end|ead-expiry):/.test(item.id));
      } else if (/i-?94|status|expire|expiration|到期|过期|身份|什么时候/.test(normalized)) {
        relevant = open.filter((item) => /i94|passport|expiry|end/.test(item.id));
      } else if (/next|接下来|下一步|该做|做什么/.test(normalized)) {
        relevant = nearest ? [nearest] : [];
      }

      if (relevant.length) {
        const facts = relevant.map((item) => fact(item, zh)).join(zh ? "；" : "; ");
        answer = zh
          ? `根据你保存的${plan.stageLabel}档案：${facts}。${nextStep(relevant[0], true)}`
          : `Based on your saved ${plan.stageLabel} profile: ${facts}. ${nextStep(relevant[0], false)}`;
      } else if (plan.missingFields.length && /calcul|check|算|查/.test(normalized)) {
        answer = zh
          ? `还差这些信息，我暂时算不准：${plan.missingFields.join("、")}。保存后我会重新计算你的计划。`
          : `I cannot calculate that reliably yet. Add: ${plan.missingFields.join(", ")}. I will recalculate the plan after you save the profile.`;
      } else {
        suggestions = exampleQuestions(open, zh);
        answer = zh
          ? `我只能查你已保存的日期和清单，这个问题我答不了。你可以试试问：${suggestions.join(" ")}`
          : `I can only look up the dates and checklist you saved, so I can't answer that one. Try asking: ${suggestions.join(" · ")}`;
      }
    }

    const sources = Array.from(new Map(relevant.flatMap(itemSources).map((source) => [source.url, source] as const)).values());
    return Response.json({
      answer,
      sources,
      ...(historyCount === 0
        ? {
            limitations: zh
              ? "仅提供一般行政信息，不构成法律建议，也不做资格判定。"
              : "General administrative information only; not legal advice and not an eligibility determination.",
          }
        : {}),
      ...(suggestions?.length ? { suggestions } : {}),
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unable to answer." },
      { status: 500 },
    );
  }
}
