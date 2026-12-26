import { releaseUploadMarker } from "../../../lib/account-write-guard";
import { eq, sql } from "drizzle-orm";
import { uploadMarkerCutoff } from "../../../lib/account-operation-limits";
import { ensureDatabase, getDb } from "../../../db";
import { documents, documentUploads } from "../../../db/schema";
import { ownerFromRequest, unauthorized } from "../../../lib/auth";
import { ALLOWED_UPLOAD_TYPES, sniffFileType } from "../../../lib/file-signatures";
import { getRuntimeBindings } from "../../../lib/runtime-env";
import {
  MAX_UPLOAD_BYTES,
  UPLOAD_CONTENTS_MISMATCH_MESSAGE,
  UPLOAD_EMPTY_MESSAGE,
  UPLOAD_TOO_LARGE_MESSAGE,
} from "../../../lib/upload-limits";
import {
  getDocument,
  listAllDocuments,
  listCases,
  listDocuments,
  loadProfile,
  ProfileNotFound,
  removeDocument,
} from "../../../lib/workspace";

const ALLOWED_TYPES = new Set(ALLOWED_UPLOAD_TYPES);

function bucket() {
  return getRuntimeBindings().BUCKET;
}

export async function GET(request: Request) {
  const owner = await ownerFromRequest(request);
  if (!owner) return unauthorized();
  const url = new URL(request.url);
  const downloadId = url.searchParams.get("download");
  const profileId = url.searchParams.get("profileId");

  try {
    await ensureDatabase();
    if (url.searchParams.get("scope") === "all" && !downloadId) {
      return Response.json({ documents: await listAllDocuments(owner) });
    }
    if (downloadId) {
      const document = await getDocument(owner, downloadId, profileId);
      if (!document) return Response.json({ error: "Document not found." }, { status: 404 });
      const object = await bucket().get(document.objectKey);
      if (!object) return Response.json({ error: "Stored file is unavailable." }, { status: 404 });
      const disposition = url.searchParams.get("inline") === "1" ? "inline" : "attachment";
      return new Response(object.body, {
        headers: {
          "content-type": document.mimeType,
          "content-disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(document.filename).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)}`,
          "cache-control": "private, no-store",
        },
      });
    }

    const rows = await listDocuments(owner, profileId);
    return Response.json({ documents: rows });
  } catch (error) {
    if (error instanceof ProfileNotFound) {
      return Response.json({ error: error.message }, { status: 404 });
    }
    return failure();
  }
}

export async function POST(request: Request) {
  const owner = await ownerFromRequest(request);
  if (!owner) return unauthorized();

  const queryProfileId = new URL(request.url).searchParams.get("profileId");

  try {
    await ensureDatabase();
    const formData = await request.formData();
    const value = formData.get("file");
    if (!(value instanceof File)) {
      return Response.json({ error: "Choose a PDF, JPEG, or PNG file." }, { status: 400 });
    }
    if (!ALLOWED_TYPES.has(value.type)) {
      return Response.json({ error: "Only PDF, JPEG, and PNG files are supported." }, { status: 400 });
    }
    if (value.size <= 0) {
      return Response.json({ error: UPLOAD_EMPTY_MESSAGE }, { status: 400 });
    }
    if (value.size > MAX_UPLOAD_BYTES) {
      return Response.json({ error: UPLOAD_TOO_LARGE_MESSAGE }, { status: 400 });
    }

    // The type the browser declared proves nothing: any client can claim
    // image/jpeg and send anything. Read the bytes once, check them against
    // the format signatures, and reuse the same bytes for the R2 upload.
    const bytes = new Uint8Array(await value.arrayBuffer());
    const sniffedType = sniffFileType(bytes);
    if (!sniffedType || sniffedType !== value.type) {
      return Response.json({ error: UPLOAD_CONTENTS_MISMATCH_MESSAGE }, { status: 400 });
    }

    const formProfileId = formData.get("profileId");
    const requestedProfileId =
      queryProfileId?.trim() ||
      (typeof formProfileId === "string" && formProfileId.trim() ? formProfileId.trim() : null);

    const profile = await loadProfile(owner, requestedProfileId);
    if (!profile && requestedProfileId) {
      return Response.json({ error: "Profile not found." }, { status: 404 });
    }
    const targetProfileId = profile?.id ?? "";

    const kind = String(formData.get("kind") ?? "Other").trim().slice(0, 40) || "Other";
    const caseIdRaw = String(formData.get("caseId") ?? "").trim();
    let caseId: string | null = null;
    if (caseIdRaw) {
      const profileCases = await listCases(owner, targetProfileId || null);
      if (!profileCases.some((row) => row.id === caseIdRaw)) {
        return Response.json({ error: "That case does not belong to this profile." }, { status: 400 });
      }
      caseId = caseIdRaw;
    }
    const id = crypto.randomUUID();
    const ownerDigest = await sha256(owner);
    const safeName = value.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-120) || "document";
    const objectKey = `${ownerDigest}/${id}/${safeName}`;
    // Register before touching R2. The deletion claim and this insert are
    // serialized by D1; deletion refuses while an unexpired upload is in progress.
    await getDb().insert(documentUploads).values({ id, owner, objectKey, createdAt: new Date().toISOString() });
    try {
      await bucket().put(objectKey, bytes.buffer, {
        httpMetadata: { contentType: sniffedType },
        customMetadata: { ownerDigest, documentId: id },
      });
      const db = getDb();
      await db.batch([
        // A put that resumes after marker expiry must clean up, never publish
        // metadata after deletion has been allowed to take over.
        db.select({ valid: sql`json(CASE WHEN EXISTS (SELECT 1 FROM document_uploads
          WHERE id = ${id} AND owner = ${owner} AND created_at >= ${uploadMarkerCutoff()})
          THEN 'true' ELSE 'upload expired' END)` }).from(sql`(SELECT 1)`),
        db.insert(documents).values({
          id, owner, profileId: targetProfileId, kind, caseId,
          filename: value.name.slice(0, 180), mimeType: sniffedType,
          sizeBytes: value.size, objectKey,
        }),
      ]);
    } catch (error) {
      // Keep the marker if cleanup itself fails: deletion must not claim that
      // a possibly still-running upload has been erased.
      await bucket().delete(objectKey);
      await releaseUploadMarker(owner, id);
      throw error;
    }
    // The file and metadata are saved. Marker housekeeping failure must not
    // invite a duplicate upload; deletion can recover after marker expiry.
    try { await releaseUploadMarker(owner, id); } catch { /* no sensitive logging */ }

    const [saved] = await getDb()
      .select({
        id: documents.id,
        profileId: documents.profileId,
        kind: documents.kind,
        caseId: documents.caseId,
        filename: documents.filename,
        mimeType: documents.mimeType,
        sizeBytes: documents.sizeBytes,
        uploadedAt: documents.uploadedAt,
      })
      .from(documents)
      .where(eq(documents.id, id))
      .limit(1);
    return Response.json({ document: saved }, { status: 201 });
  } catch {
    return failure();
  }
}

export async function DELETE(request: Request) {
  const owner = await ownerFromRequest(request);
  if (!owner) return unauthorized();
  const url = new URL(request.url);
  const id = url.searchParams.get("id") ?? "";
  const profileId = url.searchParams.get("profileId");
  if (!id) return Response.json({ error: "Document id is required." }, { status: 400 });
  try {
    const removed = await removeDocument(owner, id, profileId);
    if (!removed) return Response.json({ error: "Document not found." }, { status: 404 });
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof ProfileNotFound) {
      return Response.json({ error: error.message }, { status: 404 });
    }
    return failure();
  }
}

async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function failure() {
  return Response.json(
    { error: "Unable to update documents." },
    { status: 500 },
  );
}
