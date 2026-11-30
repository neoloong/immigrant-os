#!/bin/bash
# Send waitlist approval emails for every D1 waitlist row the operator has
# flipped to status='approved' and that has not been emailed yet.
# Idempotent: the Worker stamps waitlist.approval_email_sent_at per row, so
# re-running this never sends a duplicate. See lib/waitlist-approvals.ts.
#
# Requires the shared secret at ~/.config/cloudflare/ios-waitlist-approval-secret
# (must match the Worker's WAITLIST_APPROVAL_SECRET).
set -euo pipefail
SECRET_FILE="$HOME/.config/cloudflare/ios-waitlist-approval-secret"
if [ ! -f "$SECRET_FILE" ]; then
  echo "Missing $SECRET_FILE — provision the approval secret first." >&2
  exit 1
fi
curl -sS -X POST "https://immigrantos.com/api/waitlist-approvals" \
  -H "x-approval-secret: $(cat "$SECRET_FILE")" \
  -H "content-type: application/json" \
  -d '{}'
echo
