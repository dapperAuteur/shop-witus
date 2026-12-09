// The WitUS Inbox's limits on a submission's top-level fields, copied from its ingest schema
// (witus-inbox app/api/ingest/route.ts, read on origin/main 2026-12-09):
//
//   form_type:       z.string().min(1).max(120)
//   submitter_email: z.string().email().max(255).optional()
//   submitter_name:  z.string().min(1).max(255).optional()
//   priority:        z.enum(["normal", "high"]).default("normal")
//   payload:         z.record(z.string(), z.unknown())
//
// One bad field refuses the WHOLE submission (400). This app's installed zod (4.4.x) uses the
// same email pattern as the Inbox's zod 4.3.6 (node_modules/zod/v4/core/regexes.js `email`),
// so `inboxEmail` below is the Inbox's own rule.
//
// ./inbox-sender.ts is the Inbox's reference sender, copied verbatim, so the shaping lives
// here and ./ecosystem-events.ts applies it right before every send.

import { z } from "zod";
import type { InboxSubmission } from "./inbox-sender";

export const INBOX_FORM_TYPE_MAX = 120;
export const INBOX_EMAIL_MAX = 255;
export const INBOX_NAME_MAX = 255;

/** The Inbox's `submitter_email` rule. */
export const inboxEmail = z.string().email().max(INBOX_EMAIL_MAX);

/**
 * Shape a submission to the Inbox's limits, right before it is signed and sent.
 * - A blank or whitespace-only name is left out (a missing name is fine; an empty one is a 400).
 * - A name is trimmed and cut to 255 characters.
 * - An email is trimmed, and left out when the Inbox would refuse it (empty, malformed, too long).
 * - `form_type` is cut to 120 characters.
 */
export function toInboxContract(submission: InboxSubmission): InboxSubmission {
  const shaped: InboxSubmission = {
    ...submission,
    form_type: submission.form_type.trim().slice(0, INBOX_FORM_TYPE_MAX),
  };

  const name = typeof submission.submitter_name === "string" ? submission.submitter_name.trim() : "";
  if (name) shaped.submitter_name = name.slice(0, INBOX_NAME_MAX);
  else delete shaped.submitter_name;

  const email = typeof submission.submitter_email === "string" ? submission.submitter_email.trim() : "";
  if (email && inboxEmail.safeParse(email).success) shaped.submitter_email = email;
  else delete shaped.submitter_email;

  return shaped;
}
