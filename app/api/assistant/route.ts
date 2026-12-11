import { loadAssistantSnapshot } from "../../../lib/assistant-context";
import { ownerFromRequest, unauthorized } from "../../../lib/auth";
import { loadPlan, loadProfile } from "../../../lib/workspace";
import { deterministicAnswer } from "../../../lib/assistant-deterministic";
import { answerWithLlm } from "../../../lib/assistant-engine";
import { currentAssistantConfig } from "../../../lib/assistant-llm";
import type { ImmigrationProfile } from "../../../lib/profile";

// POST /api/assistant {question, profileId, historyCount}
//   -> {answer, sources, limitations?, suggestions?}
// With ASSISTANT_LLM_ENABLED off (the committed default) the deterministic
// engine answers from the current profile’s read-only snapshot.
// With it on, lib/assistant-engine answers from a read-only snapshot of the
// selected profile and falls back to the deterministic engine on any failure;
// those responses also carry `mode` ("llm" | "fallback") for logs.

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

    const config = currentAssistantConfig();
    if (config.enabled) {
      return Response.json(
        await answerWithLlm({
          owner,
          profile: profile as ImmigrationProfile & { id: string },
          plan,
          question,
          historyCount,
          config,
        }),
      );
    }
    const snapshot = await loadAssistantSnapshot(owner, profile as ImmigrationProfile & { id: string }, plan);
    return Response.json(deterministicAnswer(question, historyCount, plan, snapshot));
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unable to answer." },
      { status: 500 },
    );
  }
}
