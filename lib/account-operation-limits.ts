// ISO UTC timestamps are used consistently in the schema and comparisons.
export const DELETION_LOCK_MS = 10 * 60_000;
export const UPLOAD_MARKER_MS = 15 * 60_000;
export const deletionLockCutoff = () => new Date(Date.now() - DELETION_LOCK_MS).toISOString();
export const uploadMarkerCutoff = () => new Date(Date.now() - UPLOAD_MARKER_MS).toISOString();
