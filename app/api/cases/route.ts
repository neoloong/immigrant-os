import { ownerFromRequest, unauthorized } from "../../../lib/auth";
import {
  InvalidCaseInput,
  InvalidReceipt,
  listAllCases,
  listCaseEvents,
  listCases,
  ProfileNotFound,
  removeCase,
  saveCase,
  updateCaseStatus,
} from "../../../lib/workspace";

export async function GET(request: Request) {
  const owner = await ownerFromRequest(request);
  if (!owner) return unauthorized();
  const url = new URL(request.url);
  const profileId = url.searchParams.get("profileId");
  try {
    if (url.searchParams.get("scope") === "all") {
      return Response.json({ cases: await listAllCases(owner) });
    }
    const historyId = url.searchParams.get("history");
    if (historyId) {
      const events = await listCaseEvents(owner, historyId, profileId);
      if (!events) return Response.json({ error: "Case not found." }, { status: 404 });
      return Response.json({ events });
    }
    const cases = await listCases(owner, profileId);
    return Response.json({ cases });
  } catch (error) {
    if (error instanceof ProfileNotFound) {
      return Response.json({ error: error.message }, { status: 404 });
    }
    return failure(error);
  }
}

export async function POST(request: Request) {
  const owner = await ownerFromRequest(request);
  if (!owner) return unauthorized();
  const queryProfileId = new URL(request.url).searchParams.get("profileId");
  try {
    const payload = (await request.json()) as {
      receiptNumber?: string;
      formType?: string;
      nickname?: string;
      category?: string;
      filedDate?: string;
      profileId?: string;
    };
    const profileId =
      queryProfileId?.trim() ||
      (typeof payload?.profileId === "string" && payload.profileId.trim()
        ? payload.profileId.trim()
        : null);
    const saved = await saveCase(owner, payload, profileId);
    return Response.json({ case: saved }, { status: 201 });
  } catch (error) {
    if (error instanceof InvalidReceipt || error instanceof InvalidCaseInput) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof ProfileNotFound) {
      return Response.json({ error: error.message }, { status: 404 });
    }
    return failure(error);
  }
}

export async function PATCH(request: Request) {
  const owner = await ownerFromRequest(request);
  if (!owner) return unauthorized();
  const queryProfileId = new URL(request.url).searchParams.get("profileId");
  try {
    const payload = (await request.json()) as {
      id?: string;
      statusText?: string;
      profileId?: string;
    };
    const profileId =
      queryProfileId?.trim() ||
      (typeof payload?.profileId === "string" && payload.profileId.trim()
        ? payload.profileId.trim()
        : null);
    const id = typeof payload?.id === "string" ? payload.id.trim() : "";
    if (!id) return Response.json({ error: "Case id is required." }, { status: 400 });
    const saved = await updateCaseStatus(owner, id, payload?.statusText, profileId);
    if (!saved) return Response.json({ error: "Case not found." }, { status: 404 });
    return Response.json({ case: saved });
  } catch (error) {
    if (error instanceof InvalidCaseInput) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof ProfileNotFound) {
      return Response.json({ error: error.message }, { status: 404 });
    }
    return failure(error);
  }
}

export async function DELETE(request: Request) {
  const owner = await ownerFromRequest(request);
  if (!owner) return unauthorized();
  const url = new URL(request.url);
  const id = url.searchParams.get("id") ?? "";
  const profileId = url.searchParams.get("profileId");
  if (!id) return Response.json({ error: "Case id is required." }, { status: 400 });
  try {
    await removeCase(owner, id, profileId);
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof ProfileNotFound) {
      return Response.json({ error: error.message }, { status: 404 });
    }
    return failure(error);
  }
}

function failure(error: unknown) {
  return Response.json(
    { error: error instanceof Error ? error.message : "Unable to update cases." },
    { status: 500 },
  );
}
