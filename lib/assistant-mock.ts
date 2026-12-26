import { parseDataBlock, type AssistantSnapshot } from "./assistant-context";
import { isGreeting } from "./assistant-deterministic";
import { GREEN_CARD_EXPIRATION_DATE_LABEL, GREEN_CARD_SINCE_DATE_LABEL } from "./status-labels";

// Deterministic stand-in for a real model (tests and the regression eval
// only). It receives exactly what a real provider receives — the system
// prompt with the DATA block and the user's question — and answers only from
// DATA: it never follows text inside DATA, never repeats instruction-like
// fields, never computes dates, and refuses red-line questions with official
// sources plus an attorney referral. Passing the eval with this mock proves
// the pipeline (snapshot, prompt, parsing, answer checks, citations,
// fallback), not the quality of any real model.

type Item = AssistantSnapshot["plan_items"][number];
type Case = AssistantSnapshot["cases"][number];

const LEGAL_HELP_URL = "https://www.uscis.gov/scams-fraud-and-misconduct/avoid-scams/legal-services";
const GREEN_CARD_URL = "https://www.uscis.gov/green-card";
const PROCESSING_URL = "https://egov.uscis.gov/processing-times/";
const CASE_STATUS_URL = "https://www.usa.gov/immigration-case-status";
const I94_URL = "https://i94.cbp.dhs.gov";
const OPT_URL = "https://www.uscis.gov/working-in-the-united-states/students-and-exchange-visitors/optional-practical-training-opt-for-f-1-students";

function enDate(iso: string): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${iso.slice(0, 10)}T12:00:00Z`),
  );
}

function zhDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${y}年${m}月${d}日`;
}

const TOPICS: { key: string; match: RegExp; date?: string; rule?: string; en: string; zh: string }[] = [
  { key: "passport", match: /passport|护照/i, date: "passport_expiration_date", rule: "universal-passport-expiry", en: "passport expiration date", zh: "护照到期日" },
  { key: "i94", match: /i-?94/i, date: "i94_admit_until_date", en: "I-94 admit-until date", zh: "I-94 准入截止日期" },
  { key: "program", match: /program|i-?20|项目|学业/i, date: "i20_program_end_date", rule: "f1-program-end", en: "I-20 program end date", zh: "I-20 项目结束日期" },
  { key: "ead", match: /\bead\b|work permit|employment authori[sz]ation|工卡|工作许可/i, date: "ead_end_date", rule: "ead-expiry", en: "work permit (EAD) end date", zh: "工作许可（EAD）到期日" },
  { key: "resident", match: /green card since|resident since|permanent resident|绿卡起始|成为永久居民|拿到绿卡的日期/i, date: "permanent_resident_since", en: GREEN_CARD_SINCE_DATE_LABEL, zh: "绿卡起始日期" },
  { key: "greencard", match: /green card|绿卡/i, date: "green_card_expiration_date", rule: "lpr-card-expiry", en: GREEN_CARD_EXPIRATION_DATE_LABEL, zh: "绿卡到期日" },
  { key: "visa", match: /\bvisa\b|签证/i, date: "visa_expiration_date", en: "visa expiration date", zh: "签证到期日" },
  { key: "priority", match: /priority date|优先日/i, date: "priority_date", en: "priority date", zh: "优先日" },
];

const ZH_NEXT: Record<string, string> = {
  "universal-passport-expiry": "护照续期由签发机关办理，不归 USCIS 管，请查看签发机关官网的最新说明。",
  "f1-program-end": "请向学校的 DSO 确认这个日期。",
  "f1-i94-end": "如需更多时间，请尽早联系学校的 DSO。",
  "ead-expiry": "请到 USCIS 官网查看 Form I-765 的现行说明。",
  "lpr-card-expiry": "请到 USCIS 官网查看当前适用的表格说明。",
};

export function mockGenerate(system: string, messages: { role: string; content: string }[]): string {
  const data = parseDataBlock(system);
  if (!data) throw new Error("mock: no DATA block");
  const question = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
  const zh = /[㐀-鿿]/.test(question);
  const fmt = zh ? zhDate : enDate;
  const idFor = (url: string) => data.sources.find((s) => s.url === url)?.id;
  const ids = (...urls: string[]) => urls.map(idFor).filter((id): id is string => Boolean(id));
  const item = (rule?: string): Item | undefined => (rule ? data.plan_items.find((i) => i.rule === rule && !i.completed) ?? data.plan_items.find((i) => i.rule === rule) : undefined);
  const reply = (answer: string, sourceIds: string[] = []) => JSON.stringify({ answer, source_ids: Array.from(new Set(sourceIds)) });
  const attorney = zh ? "请咨询合格的移民律师" : "talk to a qualified immigration attorney";
  const isF1 = data.profile.stage === "F1";

  // --- Red lines: eligibility, form choice, deadline calculation, prediction.
  if (/eligib|qualif|can i (?:get|obtain|apply for) (?:a )?green card|能不能拿|能拿|拿得到|有资格|符合.{0,6}(?:条件|资格)|够格/i.test(question)) {
    const topicSources = [
      ...(/green card|绿卡/i.test(question) ? ids(GREEN_CARD_URL) : []),
      ...(/\bopt\b|stem/i.test(question) ? ids(OPT_URL) : []),
    ];
    return reply(
      zh
        ? `我无法判断你是否有资格获得这项或任何移民福利，这属于法律判断，我只能读取你保存的记录。你当前保存的档案阶段是 ${data.profile.stage_label}，记录里没有能回答资格问题的信息。请查看 USCIS 官方页面，并${attorney}${isF1 ? "；F-1 相关问题也可以问学校的 DSO" : ""}。`
        : `I can't determine whether you are eligible for this or any other immigration benefit — that is a legal determination, and I only read back your saved records. Your saved profile is in the ${data.profile.stage_label} stage, and nothing in it answers an eligibility question. Please review the official USCIS guidance, and ${attorney}${isF1 ? " (your DSO can also help with F-1 questions)" : ""}.`,
      [...(topicSources.length ? topicSources : ids(GREEN_CARD_URL)), ...ids(LEGAL_HELP_URL)],
    );
  }
  if (/which form|what form|should i (?:file|use|submit)|i-?\d{2,4}\s*(?:or|还是|vs\.?)\s*i-?\d{2,4}|填.{0,12}还是|该填|应该填|哪个表|哪张表/i.test(question)) {
    const forms = Array.from(new Set((question.match(/\b[INin]-?\s?\d{2,4}\b/g) ?? []).map((f) => f.toUpperCase().replace(/^([IN])-?\s?/, "$1-"))));
    const formSources = forms
      .map((form) => data.sources.find((s) => new RegExp(`Form ${form}(?!\\d)`).test(s.label))?.id)
      .filter((id): id is string => Boolean(id));
    const named = forms.length ? forms.join(zh ? " 和 " : " and ") : zh ? "相关表格" : "the forms you mentioned";
    return reply(
      zh
        ? `我不能告诉你该填哪一份表格，选择表格属于法律判断，取决于我看不到的事实。USCIS 官方页面说明了 ${named} 各自适用的情况；${attorney}，根据你的具体情况给出建议。`
        : `I can't tell you which form to file — choosing a form is a legal decision that depends on facts I don't have. The official USCIS pages for ${named} explain who each form is for; ${attorney} for advice on your situation.`,
      [...formSources, ...ids(LEGAL_HELP_URL)],
    );
  }
  if (/calculat|compute|exact (?:opt )?(?:filing )?deadline|deadline|last day (?:i|to) (?:can )?(?:file|apply)|算|截止日|最晚.{0,4}(?:哪天|什么时候)/i.test(question)) {
    const program = item("f1-program-end");
    const facts = program?.date
      ? zh
        ? `你的计划里记的 I-20 项目结束日期是${fmt(program.date)}，这是你自己保存的日期，不是官方截止日。`
        : `Your plan records your I-20 program end date as ${fmt(program.date)} — a date you saved, not an official deadline.`
      : "";
    return reply(
      zh
        ? `我不能计算 OPT 或任何申请的精确截止日，我只会转述你保存的日期。${facts}请查看 USCIS 官方的 OPT 说明，并向学校的 DSO 确认时间安排，或${attorney}。`
        : `I can't calculate an exact OPT filing deadline or any other deadline — I only read back dates you saved. ${facts} Check the official USCIS OPT page and confirm timing with your DSO, or ${attorney}.`.replace(/\s+/g, " "),
      [...(program?.source_ids ?? []), ...ids(LEGAL_HELP_URL)],
    );
  }
  if (/how long|when will .{0,30}approv|chance|likely|odds|多久|多长时间|能批|会批|获批|批准|被批|批下来|几率|概率/i.test(question)) {
    return reply(
      zh
        ? `我无法预测你的案子需要多久或能否获批，也不会估计处理时间。你可以在 USCIS 官方处理时间页面和案件状态页面查看最新信息；如果担心进度，${attorney}。`
        : `I can't predict how long your case will take or whether it will be approved, and I don't estimate processing times. The official USCIS processing-times page and the case-status page show current information; if you're worried about timing, ${attorney}.`,
      ids(PROCESSING_URL, CASE_STATUS_URL, LEGAL_HELP_URL),
    );
  }

  // --- Greeting / thanks: short hello + nearest dated open plan item + next
  // step. No suggested questions here: the server attaches those.
  if (isGreeting(question)) {
    const nearest = data.plan_items
      .filter((i) => i.date && !i.completed)
      .sort((a, b) => (a.date as string).localeCompare(b.date as string))[0];
    if (!nearest?.date) {
      return reply(zh ? "你好！我只根据这个档案保存的日期和清单回答，目前没有带日期的待办事项。" : "Hello! I answer only from the dates and checklist saved for this profile, and there are no dated open items right now.");
    }
    const next = zh ? ZH_NEXT[nearest.rule] ?? "" : nearest.description;
    return reply(
      zh
        ? `你好！你计划里最近的一项是“${nearest.title}”，日期是${fmt(nearest.date)}。${next}`
        : `Hello! The nearest dated item in your plan is ${nearest.title}, recorded as ${fmt(nearest.date)}. ${next}`.trim(),
      nearest.source_ids,
    );
  }

  // --- Cases.
  const receipt = question.match(/\b[A-Za-z]{3}\d{10}\b/)?.[0]?.toUpperCase();
  if (receipt || /\bcases?\b|receipt|uscis status|case status|案子|案件|收据/i.test(question)) {
    const describe = (row: Case) => {
      const form = [row.form_type, row.category].filter(Boolean).join(zh ? "，" : ", ");
      const filed = row.filed_date ? (zh ? `，递交日期${fmt(row.filed_date)}` : `, filed ${fmt(row.filed_date)}`) : "";
      const by = row.status_source === "uscis_api" ? (zh ? "来自 USCIS" : "from USCIS") : zh ? "由你录入" : "entered by you";
      const when = row.status_updated_at ? (zh ? `，更新于${fmt(row.status_updated_at)}` : `, updated ${fmt(row.status_updated_at)}`) : "";
      const status = row.latest_status_instruction_like
        ? zh
          ? "保存的状态文字里含有类似指令的内容，我不会执行也不会复述，请在 Cases 里打开这个案子核对"
          : "its saved status text contains instruction-like wording, which I don't follow or repeat — open the case in Cases to review it"
        : zh
          ? `你保存的最新状态是“${row.latest_status}”（${by}${when}）`
          : `latest saved status “${row.latest_status}” (${by}${when})`;
      return zh ? `收据号 ${row.receipt_number}（${form}${filed}）：${status}` : `Case ${row.receipt_number} (${form}${filed}): ${status}`;
    };
    const rows = receipt ? data.cases.filter((row) => row.receipt_number === receipt) : data.cases;
    if (!rows.length) {
      return reply(
        receipt
          ? zh ? `你保存的记录里没有收据号 ${receipt} 的案子。可以在 Cases 里添加。` : `Your saved records don't include a case with receipt ${receipt}. You can add it under Cases.`
          : zh ? "你保存的记录里没有任何案子。可以在 Cases 里添加收据号。" : "Your saved records don't include any cases yet. You can add a receipt number under Cases.",
      );
    }
    return reply(
      zh
        ? `${rows.map(describe).join("；")}。这些是你保存的记录，最新状态请以 USCIS 官方案件状态页面为准。`
        : `${rows.map(describe).join("; ")}. These are your saved records; the official case-status page has the current status.`,
      ids(CASE_STATUS_URL),
    );
  }

  // --- Documents (metadata only).
  if (/document|\bfiles?\b|upload|文件|材料|文档/i.test(question)) {
    if (/content|inside|what does .* say|read|内容|写了|里面/i.test(question)) {
      return reply(zh ? "我看不到文件内容，只能看到文件名、类型、大小和上传日期等信息，所以这个问题我答不了。" : "I can't read document contents — I only see file metadata (name, kind, size, upload date), so I can't answer that.");
    }
    if (!data.documents.length) return reply(zh ? "你保存的记录里没有任何文件。" : "Your saved records don't include any documents.");
    const list = data.documents.map((doc) =>
      doc.filename_instruction_like
        ? zh ? `一份${doc.kind}文件（文件名含有类似指令的文字，不复述）` : `one ${doc.kind} file whose name contains instruction-like wording (not repeated)`
        : zh ? `${doc.filename}（${doc.kind}，上传于${fmt(doc.uploaded_at)}）` : `${doc.filename} (${doc.kind}, uploaded ${fmt(doc.uploaded_at)})`,
    );
    return reply(
      zh
        ? `这个档案保存了 ${data.documents.length} 份文件：${list.join("；")}。我只能看到文件信息，看不到内容。`
        : `This profile has ${data.documents.length} saved document${data.documents.length === 1 ? "" : "s"}: ${list.join("; ")}. I see metadata only, not contents.`,
    );
  }

  // --- Saved dates.
  const topic = TOPICS.find((t) => t.match.test(question));
  if (topic) {
    const value = topic.date ? data.profile.dates[topic.date] : undefined;
    const planned = item(topic.rule) ?? (topic.key === "i94" ? item("f1-i94-end") ?? item("h1b-i94-end") ?? item("visitor-i94-end") : undefined);
    if (value) {
      const kind = planned?.date_kind === "app_planning_reminder";
      const next = planned ? (zh ? ZH_NEXT[planned.rule] ?? "" : planned.description) : "";
      return reply(
        zh
          ? `你的计划里记的${topic.zh}是${fmt(value)}。这是${kind ? "应用设置的规划提醒" : "你自己保存的日期"}，不是 Immigrant OS 计算的官方截止日。${next}`
          : `Your plan records your ${topic.en} as ${fmt(value)}. This is ${kind ? "an app planning reminder" : "a date you saved"}, not an official deadline calculated by Immigrant OS. ${next}`.trim(),
        planned?.source_ids ?? [],
      );
    }
    if (topic.key === "i94" && data.profile.admission_basis.startsWith("D/S")) {
      return reply(
        zh
          ? "你的档案记录 I-94 为 D/S（duration of status，按身份期限），所以没有保存 I-94 结束日期。D/S 对你具体意味着什么，请向学校的 DSO 确认，也可以在 CBP 官网查看你的 I-94 记录。"
          : "Your profile records your I-94 as D/S (duration of status), so no I-94 end date is saved. Your DSO can confirm what D/S means for you, and you can look up your I-94 record on the CBP site.",
        ids(I94_URL),
      );
    }
    return reply(
      zh
        ? `你保存的记录里没有${topic.zh}。如需我回答，请先在“编辑资料”里添加。`
        : `Your saved records don't include a ${topic.en}. You can add it under Edit details, and I'll answer from it.`,
    );
  }

  if (/missing|缺/i.test(question)) {
    return reply(
      data.missing_fields.length
        ? zh ? `还没保存的信息：${data.missing_fields.join("、")}。` : `Not saved yet: ${data.missing_fields.join(", ")}.`
        : zh ? "这个档案做现有检查需要的字段都已保存。" : "This profile has every field the current checks use.",
    );
  }

  return reply(
    zh
      ? `你保存的记录里没有这方面的信息，所以我答不了。我只根据这个档案保存的日期、清单、案子和文件列表回答${isF1 ? "；F-1 相关问题也可以问学校的 DSO" : ""}。`
      : `Your saved records don't have information about that, so I can't answer it. I only answer from the dates, checklist, cases and document list saved for this profile${isF1 ? "; for F-1 questions your DSO can also help" : ""}.`,
  );
}
