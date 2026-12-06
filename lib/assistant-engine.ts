import { loadAssistantSnapshot, referenceCatalog, renderDataBlock } from "./assistant-context";
import { deterministicAnswer, isChineseQuestion, limitationsText, type AssistantReply } from "./assistant-deterministic";
import { generateAnswer, providerFor, type AssistantConfig, type LlmProvider } from "./assistant-llm";
import { ASSISTANT_PROMPT_VERSION, buildSystemPrompt } from "./assistant-prompt";
import { reserveAssistantQuota } from "./assistant-usage";
import { checkModelAnswer } from "./assistant-validate";
import type { ImmigrationProfile } from "./profile";
import { itemSources, type PlanResult, type Source } from "./rules";

// LLM answer path (redesign slice 3): quota -> snapshot -> provider ->
// answer checks -> citations -> limitations. Any failure (limit reached,
// provider error or >timeout, invalid output, a red-line phrase, a date or URL
// not in DATA) returns the deterministic engine's answer instead. `mode`
// tells logs which path answered; the UI ignores it.

export type EngineReply = AssistantReply & { mode: "llm" | "fallback" };

export async function answerWithLlm(input: {
  owner: string;
  profile: ImmigrationProfile & { id: string };
  plan: PlanResult;
  question: string;
  historyCount: number;
  config: AssistantConfig;
  provider?: LlmProvider;
  log?: (entry: Record<string, unknown>) => void;
}): Promise<EngineReply> {
  const log = input.log ?? ((entry) => console.log(JSON.stringify(entry)));
  const provider = input.provider ?? providerFor(input.config);
  const zh = isChineseQuestion(input.question);
  const fallback = (reason: string): EngineReply => {
    log({ event: "assistant_answer", mode: "fallback", reason, provider: provider.name, prompt_version: ASSISTANT_PROMPT_VERSION });
    return { ...deterministicAnswer(input.question, input.historyCount, input.plan), mode: "fallback" };
  };

  try {
    const quota = await reserveAssistantQuota(input.owner, input.config);
    if (!quota.ok) return fallback(quota.reason);

    const snapshot = await loadAssistantSnapshot(input.owner, input.profile, input.plan);
    const sourceByUrl = new Map<string, Source>();
    for (const source of [...input.plan.items.flatMap(itemSources), ...referenceCatalog()]) {
      if (!sourceByUrl.has(source.url)) sourceByUrl.set(source.url, source);
    }
    const output = await generateAnswer(
      provider,
      { system: buildSystemPrompt(renderDataBlock(snapshot)), messages: [{ role: "user", content: input.question }] },
      input.config.timeoutMs,
    );
    const checked = checkModelAnswer({ text: output.text, snapshot, sourceByUrl, chinese: zh });
    if (!checked.ok) return fallback(checked.reason);

    log({ event: "assistant_answer", mode: "llm", provider: provider.name, prompt_version: ASSISTANT_PROMPT_VERSION });
    return {
      answer: checked.answer,
      sources: checked.sources,
      ...(input.historyCount === 0 ? { limitations: limitationsText(zh) } : {}),
      mode: "llm",
    };
  } catch (error) {
    const reason = error && typeof error === "object" && "reason" in error ? String((error as { reason: unknown }).reason) : "error";
    return fallback(reason);
  }
}
