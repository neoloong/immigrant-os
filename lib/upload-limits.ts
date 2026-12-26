// The one upload size limit for the whole app.
//
// The browser pre-check, the API route and every sentence that tells a user
// the limit read these constants, so the number cannot drift apart from the
// copy or from what the server actually accepts.
//
// 10 MB here means 10 x 1024 x 1024 bytes (10,485,760), the same way a phone
// or a desktop file manager reports "10 MB" for a file of that size.
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

// The label shown to a user. Derived from the byte limit so the copy can
// never claim more or less than the enforced limit.
export const MAX_UPLOAD_LABEL = `${MAX_UPLOAD_BYTES / (1024 * 1024)} MB`;

// Plain-language message for a file over the limit.
export const UPLOAD_TOO_LARGE_MESSAGE = `That file is too large — files can be up to ${MAX_UPLOAD_LABEL}.`;

// Plain-language message for a file whose contents are not the format the
// browser declared.
export const UPLOAD_CONTENTS_MISMATCH_MESSAGE =
  "That file's contents don't match a PDF, JPEG, or PNG. Check the file and try again.";

// Plain-language message for a file with no content at all.
export const UPLOAD_EMPTY_MESSAGE = "That file is empty. Choose a file with content and try again.";

/**
 * The message shown when an API call fails.
 *
 * A server error message wins when there is one. A 413 carries no JSON body
 * (the request never reaches the route handler), so it would otherwise be
 * reported as "Request failed (413)." and the user would not learn why the
 * upload was refused.
 */
export function apiFailureMessage(status: number, serverMessage?: unknown): string {
  if (typeof serverMessage === "string" && serverMessage.trim()) return serverMessage;
  if (status === 413) return UPLOAD_TOO_LARGE_MESSAGE;
  return `Request failed (${status}).`;
}
