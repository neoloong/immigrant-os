import { ASSISTANT_OUTPUT_SCHEMA } from "./assistant-prompt";
import { mockGenerate } from "./assistant-mock";

// Provider-agnostic LLM interface for the Q&A assistant (redesign slice 3).
// Two implementations ship:
// - "anthropic": Messages API over fetch. Needs the Worker secret
//   ANTHROPIC_API_KEY, which is deliberately NOT configured. Enabling it is a
//   paid-usage decision reserved for the owner.
// - "mock": deterministic, answers only from the DATA block; tests and the
//   regression eval only.
// Nothing calls a provider unless ASSISTANT_LLM_ENABLED is exactly "true".

export type LlmMessage = { role: "user" | "assistant"; content: string };
export type GenerateInput = { system: string; messages: LlmMessage[]; signal?: AbortSignal };
export type GenerateOutput = { text: string };
export type LlmProvider = { name: string; generateAnswer(input: GenerateInput): Promise<GenerateOutput> };

export type AssistantEnv = {
  ASSISTANT_LLM_ENABLED?: string;
  ASSISTANT_PROVIDER?: string;
  ASSISTANT_MODEL?: string;
  ANTHROPIC_API_KEY?: string;
  ANTHROPIC_BASE_URL?: string;
  ASSISTANT_USER_DAILY_LIMIT?: string;
  ASSISTANT_GLOBAL_DAILY_LIMIT?: string;
  ASSISTANT_TIMEOUT_MS?: string;
  ASSISTANT_MOCK_BEHAVIOR?: string;
};

export type AssistantConfig = {
  enabled: boolean;
  provider: "anthropic" | "mock";
  model: string;
  apiKey?: string;
  baseUrl?: string;
  userDailyLimit: number;
  globalDailyLimit: number;
  timeoutMs: number;
  mockBehavior: string;
};

export const DEFAULT_ASSISTANT_MODEL = "claude-haiku-5-5";
export const DEFAULT_USER_DAILY_LIMIT = 50;
export const DEFAULT_GLOBAL_DAILY_LIMIT = 500;
export const DEFAULT_TIMEOUT_MS = 12_000;

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function assistantConfigFromEnv(env: AssistantEnv): AssistantConfig {
  return {
    enabled: env.ASSISTANT_LLM_ENABLED === "true",
    provider: env.ASSISTANT_PROVIDER === "mock" ? "mock" : "anthropic",
    model: env.ASSISTANT_MODEL?.trim() || DEFAULT_ASSISTANT_MODEL,
    baseUrl: env.ANTHROPIC_BASE_URL?.trim().replace(/\/+$/, "") || undefined,
    apiKey: env.ANTHROPIC_API_KEY?.trim() || undefined,
    userDailyLimit: positiveInt(env.ASSISTANT_USER_DAILY_LIMIT, DEFAULT_USER_DAILY_LIMIT),
    globalDailyLimit: positiveInt(env.ASSISTANT_GLOBAL_DAILY_LIMIT, DEFAULT_GLOBAL_DAILY_LIMIT),
    timeoutMs: positiveInt(env.ASSISTANT_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
    mockBehavior: env.ASSISTANT_MOCK_BEHAVIOR?.trim() || "answer",
  };
}

// The Worker entry publishes the config per request (same pattern as the auth
// config). Absent config means disabled.
export function currentAssistantConfig(): AssistantConfig {
  const config = (globalThis as typeof globalThis & { __IMMIGRANT_ASSISTANT_CONFIG__?: AssistantConfig })
    .__IMMIGRANT_ASSISTANT_CONFIG__;
  return config ?? assistantConfigFromEnv({});
}

export class LlmError extends Error {
  constructor(readonly reason: string, message?: string) {
    super(message ?? reason);
    this.name = "LlmError";
  }
}

export function anthropicProvider(options: {
  apiKey?: string;
  model: string;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
}): LlmProvider {
  return {
    name: "anthropic",
    async generateAnswer({ system, messages, signal }) {
      if (!options.apiKey) throw new LlmError("not_configured", "ANTHROPIC_API_KEY is not configured.");
      const doFetch = options.fetchImpl ?? fetch;
      const response = await doFetch(`${options.baseUrl ?? "https://api.anthropic.com"}/v1/messages`, {
        method: "POST",
        signal,
        headers: {
          "content-type": "application/json",
          "x-api-key": options.apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: options.model,
          max_tokens: 2000,
          system,
          messages,
          output_config: { effort: "low", format: { type: "json_schema", schema: ASSISTANT_OUTPUT_SCHEMA } },
        }),
      });
      if (!response.ok) throw new LlmError(`http_${response.status}`);
      const body = (await response.json()) as { stop_reason?: string; content?: { type: string; text?: string }[] };
      if (body.stop_reason === "refusal") throw new LlmError("refusal");
      if (body.stop_reason === "max_tokens") throw new LlmError("max_tokens");
      const text = (body.content ?? []).filter((block) => block.type === "text").map((block) => block.text ?? "").join("");
      if (!text) throw new LlmError("empty");
      return { text };
    },
  };
}

// Test-only behaviors let the fallback path be exercised end to end:
// answer (default) | error | slow | invalid-json | invented-date | foreign-url.
export function mockProvider(behavior = "answer"): LlmProvider {
  return {
    name: "mock",
    async generateAnswer({ system, messages, signal }) {
      if (behavior === "error") throw new LlmError("mock_error");
      if (behavior === "slow") {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 60_000);
          signal?.addEventListener("abort", () => { clearTimeout(timer); reject(new LlmError("aborted")); }, { once: true });
        });
      }
      if (behavior === "invalid-json") return { text: "Sure! Your passport expires soon." };
      const text = mockGenerate(system, messages);
      if (behavior === "invented-date") {
        const parsed = JSON.parse(text) as { answer: string; source_ids: string[] };
        return { text: JSON.stringify({ ...parsed, answer: `${parsed.answer} Your OPT filing deadline is Oct 17, 2029.` }) };
      }
      if (behavior === "foreign-url") {
        const parsed = JSON.parse(text) as { answer: string; source_ids: string[] };
        return { text: JSON.stringify({ ...parsed, answer: `${parsed.answer} See https://example.com/visa-tips.` }) };
      }
      return { text };
    },
  };
}

export function providerFor(config: AssistantConfig, fetchImpl?: typeof fetch): LlmProvider {
  if (config.provider === "mock") return mockProvider(config.mockBehavior);
  return anthropicProvider({ apiKey: config.apiKey, model: config.model, baseUrl: config.baseUrl, fetchImpl });
}

// Runs one provider call with a hard timeout; the caller falls back to the
// deterministic engine on any throw.
export async function generateAnswer(provider: LlmProvider, input: Omit<GenerateInput, "signal">, timeoutMs: number): Promise<GenerateOutput> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new LlmError("timeout"));
    }, timeoutMs);
  });
  try {
    return await Promise.race([provider.generateAnswer({ ...input, signal: controller.signal }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
