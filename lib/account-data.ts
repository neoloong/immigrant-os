// Shared deletion scope: display copy contains no infrastructure terminology.
export const ACCOUNT_DELETION_SCOPE = [
  "All family profiles and saved dates in this account",
  "Cases, receipt numbers, status history and completed tasks",
  "Uploaded files and their saved details",
  "AI connection tokens and account-specific assistant usage records",
  "Sign-in sessions, verification codes and the signup record for your sign-in email",
];
export const ACCOUNT_DELETION_BOUNDARIES = "Deletion tries to clear this browser’s or app’s account-change marker. If storage blocks this, clear site or app data. Account deletion does not erase browser drafts or other local storage, downloaded files, imported calendar events, local reminders on other devices, or copies already received by connected AI providers. These copies must be deleted separately where they are stored. This button does not erase backups; we do not promise how long backups remain or when they will be deleted.";
export const DELETION_CONFIRMATION_NOTE = "After deletion finishes, we try to send one confirmation email to your sign-in address, with the time it finished and what was removed. If that email cannot be delivered, your account is still deleted.";
