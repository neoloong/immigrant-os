import { ACCOUNT_DELETION_SCOPE } from "./account-data";

export type DeletionConfirmation = { displayName: string; completedAt: Date };

export interface Mailer {
  sendDeletionConfirmation(email: string, details: DeletionConfirmation): Promise<void>;
  sendDeletionCode(email: string, code: string): Promise<void>;
  sendLoginCode(email: string, code: string): Promise<void>;
  sendWaitlistApproval(email: string): Promise<void>;
}

export type MailerEnv = {
  RESEND_API_KEY?: string;
  RESEND_FROM?: string;
};

const DEFAULT_FROM = "Immigrant OS <login@immigrantos.com>";
const RESEND_ENDPOINT = "https://api.resend.com/emails";

function isDevRuntime(isDevOverride?: boolean): boolean {
  if (typeof isDevOverride === "boolean") return isDevOverride;
  return Boolean(import.meta.env?.DEV);
}

export function isMailerConfigured(env: MailerEnv, isDevOverride?: boolean): boolean {
  return Boolean(env.RESEND_API_KEY?.trim()) || isDevRuntime(isDevOverride);
}

const APPROVAL_SUBJECT = "Your Immigrant OS access is open · 你的 Immigrant OS 访问已开通";
const LOGIN_URL = "https://immigrantos.com/auth/login";

function approvalText(): string {
  return [
    "Your Immigrant OS open beta access is ready. You can now sign in with this email address:",
    "好消息——你的 Immigrant OS 等候名单申请已获批准，现在可以用这个邮箱地址登录：",
    "",
    LOGIN_URL,
    "",
    "Sign-in uses a one-time code we email you; no password is needed.",
    "登录时我们会把一次性验证码发到你的邮箱，不需要密码。",
    "",
    "Immigrant OS · Open beta · Not a law firm · No legal advice",
  ].join("\n");
}

function approvalHtml(): string {
  return [
    `<div style="font-family:Inter,system-ui,-apple-system,Segoe UI,Arial,sans-serif;color:#17231f;line-height:1.6;max-width:480px;margin:0 auto;padding:24px">`,
    `<p style="font-weight:700;font-size:18px;margin:0 0 16px">Immigrant OS</p>`,
    `<p style="margin:0 0 8px">Your Immigrant OS open beta access is ready. You can now sign in with this email address:</p>`,
    `<p style="margin:0 0 16px">好消息——你的 Immigrant OS 等候名单申请已获批准，现在可以用这个邮箱地址登录：</p>`,
    `<p style="margin:0 0 16px"><a href="${LOGIN_URL}" style="display:inline-block;background:#1d5c46;color:#ffffff;text-decoration:none;font-weight:600;border-radius:10px;padding:12px 20px">Sign in · 登录</a></p>`,
    `<p style="color:#5d6b65;font-size:14px;margin:0 0 8px">Sign-in uses a one-time code we email you; no password is needed.</p>`,
    `<p style="color:#5d6b65;font-size:14px;margin:0 0 20px">登录时我们会把一次性验证码发到你的邮箱，不需要密码。</p>`,
    `<p style="color:#5d6b65;font-size:12px;border-top:1px solid #e2e7e2;padding-top:12px;margin:0">Immigrant OS · Open beta · Not a law firm · No legal advice</p>`,
    `</div>`,
  ].join("");
}

// The full-surface runner finds this message by the words "account deleted".
const DELETION_CONFIRMATION_SUBJECT = "Immigrant OS account deleted";
const SUPPORT_URL = "https://immigrantos.com/support";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function deletionConfirmationContent({ displayName, completedAt }: DeletionConfirmation): { text: string; html: string } {
  // The name is free text the account holder typed; keep it on one short line.
  const name = Array.from(displayName.replace(/[\p{Cc}\s]+/gu, " ").trim()).slice(0, 80).join("");
  const greeting = name ? `Hello ${name},` : "Hello,";
  const completed = `${completedAt.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  const done = `Your Immigrant OS account has been deleted. Deletion was completed on ${completed}.`;
  const scope = "Your profiles, cases, documents and AI connection tokens were removed from active storage. This covers:";
  const permanent = "This cannot be undone. We cannot restore the account or its records.";
  const help = "If you did not delete this account, get help here:";
  const footer = "Immigrant OS · Open beta · Not a law firm · No legal advice";
  return {
    text: [greeting, "", done, "", scope, ...ACCOUNT_DELETION_SCOPE.map((item) => `- ${item}`), "", permanent, "", help, SUPPORT_URL, "", footer].join("\n"),
    html: [
      `<div style="font-family:Inter,system-ui,-apple-system,Segoe UI,Arial,sans-serif;color:#17231f;line-height:1.6;max-width:480px;margin:0 auto;padding:24px">`,
      `<p style="font-weight:700;font-size:18px;margin:0 0 16px">Immigrant OS</p>`,
      `<p style="margin:0 0 12px">${escapeHtml(greeting)}</p>`,
      `<p style="margin:0 0 12px">${done}</p>`,
      `<p style="margin:0 0 8px">${scope}</p>`,
      `<ul style="margin:0 0 16px;padding-left:20px">${ACCOUNT_DELETION_SCOPE.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`,
      `<p style="margin:0 0 16px">${permanent}</p>`,
      `<p style="color:#5d6b65;font-size:14px;margin:0 0 20px">${help} <a href="${SUPPORT_URL}" style="color:#1d5c46">${SUPPORT_URL}</a></p>`,
      `<p style="color:#5d6b65;font-size:12px;border-top:1px solid #e2e7e2;padding-top:12px;margin:0">${footer}</p>`,
      `</div>`,
    ].join(""),
  };
}

export function createResendMailer(apiKey: string, from = DEFAULT_FROM): Mailer {
  const deliver = async (payload: Record<string, unknown>): Promise<void> => {
    const response = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ from, ...payload }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`Resend delivery failed with status ${response.status}`);
    }
  };
  return {
    async sendDeletionCode(email: string, code: string): Promise<void> {
      await deliver({ to: [email], subject: "Confirm deletion of your Immigrant OS account", text: [
        `Your account deletion code is: ${code}`,
        "This code expires in 10 minutes. It is only for deleting your account, not signing in.",
        "Enter it in Settings with the word DELETE only if you want to remove your account and all family records and uploaded files in it.",
        "If you did not request deletion, do not share or enter this code. Your account has not been deleted.",
      ].join("\n\n") });
    },
    async sendDeletionConfirmation(email: string, details: DeletionConfirmation): Promise<void> {
      await deliver({ to: [email], subject: DELETION_CONFIRMATION_SUBJECT, ...deletionConfirmationContent(details) });
    },
    async sendWaitlistApproval(email: string): Promise<void> {
      await deliver({ to: [email], subject: APPROVAL_SUBJECT, text: approvalText(), html: approvalHtml() });
    },
    async sendLoginCode(email: string, code: string): Promise<void> {
      const response = await fetch(RESEND_ENDPOINT, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          from,
          to: [email],
          subject: "Your Immigrant OS sign-in code",
          text: [
            `Your Immigrant OS sign-in code is: ${code}`,
            "",
            "This code expires in 10 minutes and can only be used once.",
            "If you did not request this code, you can ignore this email.",
            "",
            "Immigrant OS · Open beta · Not a law firm · No legal advice",
          ].join("\n"),
          html: [
            `<div style="font-family:Inter,system-ui,-apple-system,Segoe UI,Arial,sans-serif;color:#17231f;line-height:1.6;max-width:480px;margin:0 auto;padding:24px">`,
            `<p style="font-weight:700;font-size:18px;margin:0 0 16px">Immigrant OS</p>`,
            `<p style="margin:0 0 12px">Use this 6-digit code to sign in:</p>`,
            `<p style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:6px;background:#f8f9f6;border:1px solid #e2e7e2;border-radius:12px;padding:16px 20px;text-align:center;margin:0 0 16px">${code}</p>`,
            `<p style="color:#5d6b65;font-size:14px;margin:0 0 8px">This code expires in 10 minutes and can only be used once.</p>`,
            `<p style="color:#5d6b65;font-size:14px;margin:0 0 20px">If you did not request this code, you can ignore this email.</p>`,
            `<p style="color:#5d6b65;font-size:12px;border-top:1px solid #e2e7e2;padding-top:12px;margin:0">Immigrant OS · Open beta · Not a law firm · No legal advice</p>`,
            `</div>`,
          ].join(""),
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        throw new Error(`Resend delivery failed with status ${response.status}`);
      }
    },
  };
}

export function createDevMailer(isDevOverride?: boolean): Mailer {
  const dev = isDevRuntime(isDevOverride);
  return {
    async sendDeletionCode(): Promise<void> { throw new Error("Deletion email delivery is not configured."); },
    async sendDeletionConfirmation(): Promise<void> { throw new Error("Deletion email delivery is not configured."); },
    async sendWaitlistApproval(email: string): Promise<void> {
      if (!dev) {
        throw new Error("Email delivery is not configured.");
      }
      console.info(`[dev-mailer] Immigrant OS waitlist approval for ${email}`);
    },
    async sendLoginCode(email: string, code: string): Promise<void> {
      if (!dev) {
        throw new Error("Email delivery is not configured.");
      }
      console.info(`[dev-mailer] Immigrant OS sign-in code for ${email}: ${code}`);
    },
  };
}

export function createMailer(env: MailerEnv, options?: { isDev?: boolean }): Mailer {
  const apiKey = env.RESEND_API_KEY?.trim();
  if (apiKey) {
    return createResendMailer(apiKey, env.RESEND_FROM?.trim() || DEFAULT_FROM);
  }
  return createDevMailer(options?.isDev);
}

export async function sendLoginCode(email: string, code: string, env: MailerEnv = {}): Promise<void> {
  await createMailer(env).sendLoginCode(email, code);
}

export async function sendWaitlistApproval(email: string, env: MailerEnv = {}): Promise<void> {
  await createMailer(env).sendWaitlistApproval(email);
}
