import { visitorGateMessage } from "./extension";
import type { AssistantSnapshot } from "./assistant-context";
import { formatDate, itemSources, segmentPlan, SOURCES, type PlanItem, type PlanResult, type Source } from "./rules";
import { GREEN_CARD_EXPIRATION_DATE_LABEL, GREEN_CARD_SINCE_DATE_LABEL } from "./status-labels";
import { MAX_UPLOAD_LABEL } from "./upload-limits";

export type AssistantReply = {
  answer: string;
  sources: Source[];
  limitations?: string;
  suggestions?: string[];
};

// Deterministic assistant (UX audit 2026-11-29, spec D interim fixes):
// - the answer follows the question's language (Chinese in, Chinese out);
// - greetings get a greeting, not a plan dump;
// - a question that matches nothing explains what can be asked and offers
//   example questions generated from this profile's actual items, instead of
//   reading the first three plan items aloud;
// - sources come only from the items the answer is actually about;
// - limitations accompany every answer, including later turns.

const ZH_NEXT_STEP: Record<string, string> = {
  "universal-passport-expiry": "续期由护照签发机关办理，不归 USCIS 管；请先查签发机关官网的最新续期说明。",
  "f1-i94-end": "这是你保存的 I-94 日期；如需更多时间，请尽早联系学校的 DSO。",
  "f1-program-end": "请向 DSO 确认项目结束日期，并询问 OPT 申请窗口与推荐截止时间。",
  "h1b-extension-planning": "这是按你保存的 I-94 日期提前六个月设的规划日期，不会发送通知；请尽早与雇主和律师沟通延期安排。",
  "h1b-i94-end": "请核对你最新的 I-94 记录与这个日期是否一致，有疑问时咨询合格律师。",
  "visitor-i94-end": "请核对现行 I-94 及之后 USCIS 通知上的入境类别和日期。I-539 是否适用取决于具体情况；本应用不判断资格或法律期限。",
  "gc-visa-bulletin": "请打开本月的 Visa Bulletin，与你保存的优先日对照查看。",
  "gc-case-receipts": "把每个 USCIS 收据号加到 Cases 里，查状态时都在一处。",
  "lpr-card-expiry": "请到 USCIS 官网查看当前适用的表格说明，临近时咨询合格律师。",
  "lpr-n400-review": "请打开 USCIS 的 Form N-400 官方指引，对照居留与出行要求自查。",
  "ead-expiry": "请到 USCIS 官网按你的类别查看 Form I-765 的现行说明。",
  "green-card-holder-note": "此档案已记录绿卡信息，因此未显示仅适用于申请人的 Visa Bulletin 与优先日提示。如记录有误，请核对阶段与已保存日期：如仍在申请中，请选择绿卡申请阶段和当前步骤；如已持有绿卡，请选择绿卡阶段并填写相关日期。",
  "visa-expiration-info": "签证有效期仅用于前往美国入境口岸申请入境，不代表在美合法停留期限；具体停留期限以 CBP 入境决定及 I-94 记录为准。",
};

const ZH_TITLE: Record<string, string> = {
  "universal-passport-expiry": "护照到期",
  "f1-i94-end": "已保存的 I-94 日期",
  "f1-program-end": "I-20 项目结束",
  "h1b-extension-planning": "I-94 延期规划提醒",
  "h1b-i94-end": "I-94 到期",
  "visitor-i94-end": "已保存的 I-94 日期",
  "gc-visa-bulletin": "查看本月 Visa Bulletin",
  "gc-case-receipts": "登记 USCIS 收据",
  "lpr-card-expiry": "绿卡到期",
  "lpr-n400-review": "查阅官方入籍资格指引",
  "ead-expiry": "工作许可（EAD）到期",
  "green-card-holder-note": "此档案未显示 Visa Bulletin 检查",
  "visa-expiration-info": "签证到期日说明（仅供入境参考，非合法停留期限）",
};

const EXAMPLES: { match: (item: PlanItem) => boolean; en: string; zh: string }[] = [
  { match: (i) => i.id.startsWith("universal-passport-expiry:"), en: "When does my passport expire?", zh: "我的护照什么时候到期？" },
  { match: (i) => i.id.includes("i94"), en: "When does my I-94 admission end?", zh: "我的 I-94 哪天到期？" },
  { match: (i) => i.id.startsWith("f1-program-end:"), en: "When does my I-20 program end?", zh: "我的 I-20 项目哪天结束？" },
  { match: (i) => i.id.startsWith("lpr-card-expiry:"), en: "When does my Green Card expire?", zh: "我的绿卡什么时候到期？" },
  { match: (i) => i.id.startsWith("ead-expiry:"), en: "When does my work permit expire?", zh: "我的工作许可什么时候到期？" },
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
  if (zh && ruleKey(item) === "visitor-i94-end") {
    if (item.description.includes("Visa Waiver Program")) return visitorGateMessage("WT", true);
    if (item.description.startsWith("First verify")) return visitorGateMessage("", true);
  }
  if (zh) return ZH_NEXT_STEP[ruleKey(item)] ?? item.description;
  return item.description;
}

// Example questions built from this person's actual open items. Server-side
// only: the LLM path attaches these too (never model-written suggestions).
export function exampleQuestions(items: PlanItem[], zh: boolean): string[] {
  const out: string[] = [];
  for (const example of EXAMPLES) {
    if (items.some(example.match)) out.push(zh ? example.zh : example.en);
    if (out.length >= 3) break;
  }
  if (!out.length) out.push(zh ? "如何添加日期？" : "How do I add dates?");
  return out;
}

export function isChineseQuestion(question: string): boolean {
  return /[㐀-鿿]/.test(question);
}

// Limitations are attached by the server (never by a model).
// Greeting / thanks detection shared by the deterministic engine and the LLM
// path (which attaches server-generated suggestions to greeting answers).
export function isGreeting(question: string): boolean {
  return (
    /^(ni\s*hao|nin\s*hao|你好|您好|哈喽|哈啰|嗨|hello|hi|hey|谢谢|多谢|感谢|thanks|thank you)/i.test(question) &&
    question.length <= 24
  );
}

export function limitationsText(zh: boolean): string {
  return zh
    ? "仅显示已保存记录及应用规划参考；不构成法律建议，不判定法律期限或资格。计划的相对日期以服务器 UTC 日期为参考，不代表递交截止时间。"
    : "Saved records and app-generated planning references only; not legal advice or a legal deadline or eligibility determination. Relative plan dates use the server UTC date and are not filing cutoffs.";
}

const DATE_LABELS: Record<string, [string, string]> = {
  i20_program_end_date: ["I-20 program end date", "I-20 项目结束日期"],
  i94_admit_until_date: ["I-94 admit-until date", "I-94 准入截止日期"],
  passport_expiration_date: ["Passport expiration date", "护照到期日期"],
  visa_expiration_date: ["Visa expiration date", "签证到期日期"],
  ead_end_date: ["Work permit (EAD) end date", "工作许可（EAD）到期日期"],
  priority_date: ["Priority date", "优先日"],
  permanent_resident_since: [GREEN_CARD_SINCE_DATE_LABEL, "绿卡起始日期"],
  green_card_expiration_date: [GREEN_CARD_EXPIRATION_DATE_LABEL, "绿卡到期日期"],
};
const MISSING_ZH: Record<string, string> = {
  "Program end date from Form I-20": "I-20 项目结束日期",
  "I-94 admission basis (D/S or fixed date)": "I-94 准入方式（D/S 或固定日期）",
  "I-94 admit-until date": "I-94 准入截止日期",
  "Most recent I-94 admit-until date": "最新 I-94 准入截止日期",
  "Priority date": "优先日", [GREEN_CARD_SINCE_DATE_LABEL]: "绿卡起始日期",
  [GREEN_CARD_EXPIRATION_DATE_LABEL]: "绿卡到期日期",
};
const LEGAL_SOURCE: Source = { label: "USCIS: Find legal services", url: "https://www.uscis.gov/scams-fraud-and-misconduct/avoid-scams/legal-services", ruleVersion: "Official reference · check current instructions" };
const CASE_SOURCE: Source = { label: "USCIS: Check case status", url: "https://egov.uscis.gov/", ruleVersion: "Official reference · check current instructions" };

// Questions about the assistant itself, the selected person, or document
// numbers. The first two match the whole question (after polite lead-ins), so
// a longer question that merely mentions a model or a name keeps its own intent.
type MetaIntent = "identity" | "who-am-i" | "passport-number" | "green-card-number" | "other-number";

const AI_NAME = "(?:chat ?gpt|gpt[\\w.-]*|openai|claude|anthropic|gemini|copilot|deepseek|llama|grok|qwen|minimax)";
const AI_KIND = `(?:ai|bot|robot|chat ?bot|llm|(?:large )?language model|human|(?:real )?person|real|${AI_NAME})`;
const IDENTITY_EN = [
  /^(?:who|what)(?: exactly)? are you(?: exactly| really)?$/,
  /^(?:what is|what's) your name$/,
  /^(?:who|what) is this (?:assistant|ai|bot|chat ?bot)$/,
  /^(?:what|which)(?: is|'s)?(?: the| your| kind of| type of| underlying| large| language| ai)* (?:model|llm|ai|chat ?bot)(?: model| version)?(?: (?:(?:that )?(?:are you|you are|you're)(?: using| running(?: on)?| based on| built on| powered by)?|is this|(?:do )?you (?:use|run on)|does (?:this|the) (?:app|assistant) use|(?:is )?(?:behind|powers|powering) (?:you|this(?: app| assistant)?|the assistant)))?$/,
  new RegExp(`^(?:are you|is this|do you use|do you run on)(?: just| really| actually| an?| using| based on| built on| powered by| running on)* ${AI_KIND}(?: assistant| model| bot)?(?: or [\\w .-]{1,24})?$`),
];
const IDENTITY_ZH = [
  /^[你您](?:到底|究竟)?(?:是谁|叫什么(?:名字)?|是什么(?:东西|ai|人工智能|助手|机器人)?|是(?:做|干)什么的)$/,
  /^[你您](?:到底|究竟|现在|目前|背后)*(?:是|在)?(?:用|使用|基于|运行)?(?:的|了)?(?:是)?(?:什么|哪个|哪种|哪一个|哪款)(?:ai|人工智能|大|语言)*(?:模型|ai)(?:的)?$/,
  new RegExp(`^[你您](?:到底|究竟)?(?:是不是|是|用的是|用的)(?:一个|个)?(?:ai|人工智能|机器人|真人|人类?|${AI_NAME})(?:助手|模型|机器人)?$`),
];
const WHO_AM_I_EN = /^(?:who (?:am i|i am)(?: here| signed in as| logged in as| viewing| looking at)?|(?:what is|what's) my name|(?:whose|who's|which) profile (?:is this|is selected|am i (?:on|in|using|viewing|looking at)))$/;
const WHO_AM_I_ZH = /^(?:我是谁|我(?:的名字)?叫什么(?:名字)?|我的名字(?:是什么)?|(?:这|现在|当前)是谁的(?:档案|资料))$/;
const NUMBER_EN = "(?:number|num\\b|no\\.|no(?=[\\s?!.]*$)|#)";
const PASSPORT_NUMBER = new RegExp(`\\bpassport(?:'s)? ?${NUMBER_EN}|\\bnumber (?:on|of|in|for) (?:my |the |your )?passport\\b|护照(?:的)?(?:号|编号)`);
const GREEN_CARD_NUMBER = new RegExp(`\\bgreen card(?:'s)? ?${NUMBER_EN}(?!s)|\\bnumber (?:on|of) (?:my |the )?green card\\b|绿卡(?:的)?(?:号|编号|卡号)`);
const OTHER_NUMBER = /\ba-(?:number|no\b|#)|\b(?:my|the) a (?:number|#)|\ba#|\balien (?:registration )?(?:number|no\b|#)|\bssn\b|\bsocial security (?:number|no\b|#)|(?<![a-z])a[- ]?号|外国人(?:登记|注册)号|(?:社会安全|社安|社保)(?:的)?(?:号|卡号)/;
// How to obtain a number is a different question from what it is.
const OBTAIN_NUMBER = /\bhow\b.*\b(?:get|apply|request|obtain|replace)\b|\bi need (?:an?|to (?:get|apply|obtain))\b|申请|办理|补办|需要(?:申请|办理|补办)/;

function metaIntent(question: string): MetaIntent | undefined {
  const q = question.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u2010-\u2015]/g, "-").replace(/\s+/g, " ").trim();
  const en = q
    .replace(/\bwhats\b/g, "what's")
    .replace(/\b(?:are|r) (?:you|u)\b/g, "are you")
    .replace(/^(?:(?:hi|hello|hey|ok|okay|so|and|please)\b[ ,.!]*)+/, "")
    .replace(/^(?:(?:can|could) you (?:please )?tell me|(?:please )?tell me|do you know) /, "")
    .replace(/[ ?!.]+$/, "")
    .replace(/ (?:right now|now|currently|today)$/, "");
  const zh = q
    .replace(/[\s，。！？、,.!?]+/g, "")
    .replace(/^(?:你好|您好|嗨|请问|请告诉我|告诉我|[你您]知道(?=我))+/, "")
    .replace(/[吗嘛呢啊呀吧]+$/, "");
  if (IDENTITY_EN.some((p) => p.test(en)) || IDENTITY_ZH.some((p) => p.test(zh))) return "identity";
  if (WHO_AM_I_EN.test(en) || WHO_AM_I_ZH.test(zh)) return "who-am-i";
  if (OBTAIN_NUMBER.test(q)) return undefined;
  if (PASSPORT_NUMBER.test(q)) return "passport-number";
  if (GREEN_CARD_NUMBER.test(q)) return "green-card-number";
  if (OTHER_NUMBER.test(q)) return "other-number";
  return undefined;
}

// Intent order is deliberate: legal judgments, product usage, cases/documents,
// saved dates, questions about the assistant, person or document numbers, then
// plan questions. A generic 'status' or 'expire'
// never selects unrelated dates. Snapshot data stays within one profile.
export function deterministicAnswer(question: string, historyCount: number, plan: PlanResult, snapshot?: AssistantSnapshot): AssistantReply {
  const zh = isChineseQuestion(question);
  const q = question.toLowerCase();
  const displayDate = (value: string) => zh ? zhDate(value.slice(0, 10)) : formatDate(value.slice(0, 10));
  const open = plan.items.filter((item) => !item.completed);
  const dates = snapshot?.profile.dates ?? {};
  const missing = plan.missingFields.map((field) => zh ? MISSING_ZH[field] ?? field : field).join(zh ? "、" : ", ");
  const choose = (en: string, cn: string) => zh ? cn : en;
  let relevant: PlanItem[] = [];
  let sources: Source[] = [];
  let answer: string;
  let suggestions: string[] | undefined;
  const meta = metaIntent(question);
  const missingAnswer = () => missing
    ? choose(`Missing saved information: ${missing}. Open Family members, choose this person, and edit their details. Enter only dates from their records.`, `尚未保存：${missing}。请在家庭成员页面选择此人，编辑资料并填写其记录上的日期。`)
    : choose("No required date fields are missing for the supported checks. This does not mean your documents are complete or that you are eligible for anything.", "现有检查所需的日期字段已填写。这不代表文件齐全，也不是资格判定。");
  const examples = () => exampleQuestions(plan.items, zh);
  if (/eligib|qualif|approv|deni(?:al|ed)|guarantee|legal|lawful|allowed to|consequences|overstay|deport|can i (?:stay|work|file|apply|extend|get a green card)|should i (?:file|apply|renew)|filing deadline|how long.*(?:case|uscis)|when.*(?:approved|file|apply|renew)|how long.*(?:approval|processing)|documents.*(?:need|required|missing)|which documents|资格|能批|获批|批准|拒签|拒绝|合法|违法|逾期|遣返|需要.*(?:材料|文件)|缺.*(?:材料|文件)|能否.*(?:工作|停留|申请)|可以.*(?:工作|停留|申请)|该.*申请/.test(q)) {
    answer = choose("I cannot judge eligibility, approval, legal consequences or when you should file. Check the official instructions and ask a qualified immigration attorney; for student questions, your DSO can also help.", "我不能判断资格、是否会获批、法律后果或应何时递交申请。请查阅官方说明并咨询合格移民律师；学生问题也可向学校 DSO 咨询。");
    sources = [LEGAL_SOURCE];
  } else if (/(?:how|where).*(?:add|edit|save).*(?:date|profile)|如何.*(?:日期|资料)/.test(q)) {
    answer = choose("Open Family members, select the person, then edit their details to save dates from their records. Do not guess missing dates.", "打开家庭成员页面，选择此人并编辑资料，填写其记录上的日期。不要猜测缺失日期。");
  } else if (/(?:how|where).*(?:family|member)|怎么.*(?:家人|家庭)|如何.*(?:家人|家庭)/.test(q)) {
    answer = choose("Open the family switcher, choose Manage family members, then Add family member. Save their details, then select them in the switcher to view their records.", "打开家庭切换菜单，选择管理家庭成员，然后添加家庭成员。保存后在切换菜单中选择此人以查看其记录。");
  } else if (/(?:how|where).*(?:upload|document)|怎么.*上传|如何.*上传/.test(q)) {
    answer = choose(`Select the person in the family switcher, open Documents, choose a PDF, JPEG or PNG up to ${MAX_UPLOAD_LABEL}, select its type, and upload it. Dates are not read from files.`, `先选择家庭成员，再打开文件页面，选择不超过 ${MAX_UPLOAD_LABEL} 的 PDF、JPEG 或 PNG，选择类型并上传。系统不会读取文件中的日期。`);
  } else if (/export|calendar|导出|日历/.test(q)) {
    answer = choose("Open Action plan and export the calendar file. It contains open dated tasks as all-day events on their plan dates, plus planning-window events where applicable. It is a snapshot with calendar alarms handled by your calendar app after import; later edits do not auto-sync. Calendar export does not schedule app notifications. Supported app builds offer separate opt-in device reminders in Settings.", "在行动计划页面导出日历文件。未完成且有日期的事项会作为对应日期的全天事件导出，并在适用时包含规划窗口开启事件。这是包含日历闹钟的快照；导入后由你的日历应用处理闹钟，后续修改不会自动同步。导出日历不会安排应用通知。支持此功能的应用版本可在设置中另行开启设备本地提醒。");
  } else if (/connect.*(?:agent|assistant)|连接.*(?:助手|agent|ai)/.test(q)) {
    answer = choose("On the Settings page, open Connect your own AI assistant. If you use Codex, Claude Code or Google Antigravity, choose Copy setup message and paste it there. For Claude web or Desktop chat, follow the manual connector steps at /agents. Keep your token private.", "在设置页面打开连接自己的 AI 助手。如果您使用 Codex、Claude Code 或 Google Antigravity，请点 Copy setup message（复制设置文字）并粘贴进去；Claude 网页或桌面聊天请按 /agents 的手动连接步骤操作。不要分享令牌。");
  } else if (/case|receipt|案件|收据/.test(q)) {
    if (!snapshot) answer = choose("Case records are unavailable in this answer. Open Cases to review your saved receipts; I cannot fetch live USCIS status.", "此回答无法读取案件记录。请到案件页面查看已保存的收据；我不能获取 USCIS 实时状态。");
    else if (!snapshot.cases.length) answer = choose("No receipts are saved for this profile. Open Cases and add the receipt number from a USCIS notice. I cannot fetch live USCIS status.", "此档案尚未保存收据。请在案件页面添加 USCIS 通知上的收据号。我不能获取 USCIS 实时状态。");
    else answer = choose("Saved case records: ", "已保存的案件记录：") + snapshot.cases.map((row) => `${row.receipt_number}: ${row.latest_status_instruction_like ? choose("Status text omitted", "状态文字已省略") : row.latest_status} (${choose("recorded", "记录时间")}: ${row.status_updated_at ? displayDate(row.status_updated_at) : choose("not recorded", "未记录")})`).join("; ") + choose(". These are saved records, not live USCIS status. Check the official USCIS site for the current status.", "。这些是已保存的记录，不是 USCIS 实时状态。请在 USCIS 官网查询当前状态。");
    sources = [CASE_SOURCE];
  } else if (/document|uploaded|文件|上传|材料/.test(q)) {
    answer = !snapshot ? choose("Document records are unavailable in this answer. Open Documents to see your saved files.", "此回答无法读取文件记录，请到文件页面查看。")
      : !snapshot.documents.length ? choose("No documents are uploaded for this profile. Open Documents to upload a file. I only use metadata, never file contents.", "此档案尚未上传文件。请到文件页面上传。我只使用文件信息，不读取文件内容。")
      : choose("Uploaded documents (metadata only): ", "已上传文件（仅文件信息）：") + snapshot.documents.map((row) => `${row.filename_instruction_like ? choose("Filename omitted", "文件名已省略") : row.filename} — ${row.kind}, ${displayDate(row.uploaded_at)}`).join("; ") + choose(". I do not read file contents or judge whether your documents are complete.", "。我不读取文件内容，也不判断材料是否齐全。");
  } else if (/missing|缺|少了/.test(q)) {
    answer = missingAnswer();
  } else if (/dates.*saved|saved dates|保存.*日期|日期.*保存/.test(q)) {
    answer = Object.keys(dates).length ? choose("Dates you saved: ", "已保存的日期：") + Object.entries(dates).map(([key, value]) => `${DATE_LABELS[key]?.[zh ? 1 : 0] ?? key}: ${displayDate(value)}`).join("; ")
      : choose("No saved dates are available for this profile. ", "此档案没有可用的已保存日期。") + missingAnswer();
  } else if (meta === "identity") {
    answer = choose("I am the assistant built into Immigrant OS. I answer from your saved records using fixed rules. I am not a general chat AI.", "我是 Immigrant OS 内置的助手，按固定规则根据你保存的记录回答，不是通用聊天 AI。");
  } else if (meta === "who-am-i") {
    const person = snapshot?.profile;
    if (!person) answer = choose("Your profile is unavailable in this answer. Open Family members to create or select a profile.", "此回答无法读取你的档案。请在家庭成员页面创建或选择档案。");
    else if (!person.display_name.trim()) answer = choose(`The selected profile has no saved name — ${person.stage_label}. Open Family members to add a name, or to create or select another profile.`, `当前选择的档案没有保存姓名：${person.stage_label}。请在家庭成员页面添加姓名，或创建、选择其他档案。`);
    else if (person.display_name_instruction_like) answer = choose(`You are viewing the selected profile — ${person.stage_label}. Profile name omitted.`, `你正在查看当前选择的档案：${person.stage_label}。档案姓名已省略。`);
    else answer = choose(`You are viewing ${person.display_name}’s profile — ${person.stage_label}.`, `你正在查看 ${person.display_name} 的档案：${person.stage_label}。`);
  } else if (meta) {
    answer = choose("Immigrant OS does not store document numbers such as passport, A-number, Green Card or Social Security numbers. It stores only the dates you save from those documents.", "Immigrant OS 不保存护照号、A 号码、绿卡号或社会安全号等证件号码，只保存你填写的证件日期。");
    const key = meta === "passport-number" ? "passport_expiration_date" : meta === "green-card-number" ? "green_card_expiration_date" : undefined;
    if (key) {
      const label = DATE_LABELS[key][zh ? 1 : 0];
      answer += dates[key] ? choose(` Saved ${label}: ${displayDate(dates[key])}.`, `已保存的${label}：${displayDate(dates[key])}。`)
        : choose(` No ${label} is saved. Edit this person’s details in Family members to add it from their records.`, `尚未保存${label}。请在家庭成员页面编辑此人资料，填写其记录上的日期。`);
    }
  } else if (/next|接下来|下一步|该做|做什么/.test(q)) {
    const groups = segmentPlan(open, snapshot?.today ?? plan.generatedAt.slice(0, 10));
    relevant = [...groups.attention, ...groups.coming].slice(0, 3);
    if (relevant.length) answer = choose("Your plan currently lists: ", "当前计划列出：") + relevant.map((i) => fact(i, zh)).join("; ") + " " + nextStep(relevant[0], zh);
    else {
      const next = groups.later.filter((i) => i.opensAt).sort((a, b) => a.opensAt!.localeCompare(b.opensAt!))[0];
      answer = choose("No dated tasks need attention in the current plan window.", "当前计划窗口内没有需要关注的日期事项。");
      if (next) answer += choose(` The next planning window opens ${displayDate(next.opensAt!)}: ${next.title}.`, ` 下一个计划窗口于 ${displayDate(next.opensAt!)} 开始：${ZH_TITLE[ruleKey(next)] ?? next.title}。`);
      if (groups.ongoing.length) answer += choose(" Ongoing reviews: ", " 常设检查：") + groups.ongoing.map((i) => fact(i, zh)).join("; ");
      if (missing) answer += " " + missingAnswer();
      if (!open.length && !missing) answer += choose(" You can add a date in Family members or a receipt in Cases.", "可在家庭成员页面添加日期，或在案件页面添加收据。");
    }
  } else if (isGreeting(question)) {
    answer = choose("Hello! I can look up this profile’s saved dates, case records, document names and plan.", "你好！我可以查看此档案已保存的日期、案件记录、文件名和计划。");
    if (!Object.keys(dates).length) answer += " " + missingAnswer();
    suggestions = examples();
  } else {
    let key: string | undefined;
    if (/issued|issue date|issuance|interview|appointment|arrival|entry date|start date|签发|面试|入境日期|开始日期/.test(q)) key = undefined;
    else if (/green card since|resident since|become.*resident|绿卡起始|居民起始|取得.*绿卡/.test(q)) key = "permanent_resident_since";
    else if (/priority|优先日/.test(q)) key = "priority_date";
    else if (/passport|护照/.test(q)) key = "passport_expiration_date";
    else if (/green card|绿卡/.test(q)) key = "green_card_expiration_date";
    else if (/visa|签证/.test(q)) key = "visa_expiration_date";
    else if (/i-?94/.test(q)) key = "i94_admit_until_date";
    else if (/i-?20|program.*end|项目.*结束/.test(q)) key = "i20_program_end_date";
    else if (/ead|work permit|工作许可/.test(q)) key = "ead_end_date";
    // Only date lookups: a bare topic or strategy question is not a request
    // to dump all of that topic's tasks.
    if (key && /date|expir|end|renewal|since|become.*resident|日期|到期|哪天|什么时候|绿卡起始|居民起始|取得.*绿卡/.test(q)) {
      const ruleForDate: Record<string, RegExp> = {
        passport_expiration_date: /^universal-passport-expiry:/,
        green_card_expiration_date: /^lpr-card-expiry:/,
        i94_admit_until_date: /^(f1-i94-end|h1b-i94-end|visitor-i94-end):/,
        i20_program_end_date: /^f1-program-end:/,
        ead_end_date: /^ead-expiry:/,
        visa_expiration_date: /^visa-expiration-info:/,
      };
      if (dates[key] && ruleForDate[key]) relevant = plan.items.filter((i) => ruleForDate[key].test(i.id));
      const label = DATE_LABELS[key][zh ? 1 : 0];
      answer = dates[key] ? choose(`Saved ${label}: ${displayDate(dates[key])}.`, `已保存的${label}：${displayDate(dates[key])}。`)
        : choose(`No ${label} is saved. Edit this person’s details in Family members to add it from their records.`, `尚未保存${label}。请在家庭成员页面编辑此人资料，填写其记录上的日期。`);
      if (key === "passport_expiration_date") answer += choose(" Check renewal instructions with the passport’s issuing authority.", "请查护照签发机关的续期说明。");
      if (key === "visa_expiration_date" && dates[key]) {
        answer += choose(" Visa validity is the period to travel to a U.S. port of entry and does not reflect authorized stay; CBP determines length of stay at entry (shown on your I-94 or admission record).", "签证有效期仅用于前往美国入境口岸申请入境，不代表合法停留期限；停留期限由 CBP 在入境时决定并显示在 I-94 或入境记录上。");
        sources.push(SOURCES.visaExpiration);
      }
      if (key === "i94_admit_until_date" && snapshot?.profile.admission_basis.startsWith("D/S")) answer = choose("Your saved I-94 admission basis is D/S, not a fixed end date. Check the official record and ask your DSO about your situation.", "你保存的 I-94 准入方式是 D/S，没有固定截止日期。请核对官方记录并向 DSO 咨询。");
    } else {
      suggestions = examples();
      answer = choose("I cannot answer that question. I can look up saved dates, case records, document names, missing information and plan tasks, or explain how to use the app.", "这个问题我答不了。我可以查看已保存的日期、案件记录、文件名、缺失信息和计划事项，或说明应用的使用方法。");
    }
  }
  sources = [...new Map([...sources, ...relevant.flatMap(itemSources)].map((s) => [s.url, s])).values()];
  return { answer, sources, limitations: limitationsText(zh), ...(suggestions?.length ? { suggestions } : {}) };
}
