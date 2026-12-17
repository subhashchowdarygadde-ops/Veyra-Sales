/**
 * The invitation email: one per invited person, with their own single-use link. Plain text is
 * always included; the HTML part is a simple, table-based layout that renders in Outlook, Gmail and
 * mobile clients. Every value from users (names, the personal note) is escaped.
 */
export interface InvitationEmailInput {
  organizationName: string;
  inviterName: string;
  inviteeName: string | null;
  roleName: string;
  acceptUrl: string;
  expiresAt: Date;
  timezone: string;
  personalMessage: string | null;
  reminder: boolean;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function formatExpiry(d: Date, timezone: string): string {
  try {
    const when = new Intl.DateTimeFormat("en-GB", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: timezone,
    }).format(d);
    return `${when} (${timezone.replace(/_/g, " ")} time)`;
  } catch {
    return d.toISOString();
  }
}

export function invitationEmail(i: InvitationEmailInput): { subject: string; text: string; html: string } {
  const greeting = i.inviteeName ? `Hi ${i.inviteeName.split(/\s+/)[0]},` : "Hello,";
  const expires = formatExpiry(i.expiresAt, i.timezone);
  const subject = i.reminder
    ? `Reminder: join ${i.organizationName} on VEYRA Sales`
    : `${i.inviterName} invited you to join ${i.organizationName} on VEYRA Sales`;

  const text = [
    greeting,
    "",
    `${i.inviterName} has invited you to join ${i.organizationName} on VEYRA Sales as ${i.roleName}.`,
    ...(i.personalMessage ? ["", `Message from ${i.inviterName}:`, `"${i.personalMessage}"`] : []),
    "",
    "Accept your invitation and create your password here:",
    i.acceptUrl,
    "",
    `This link is personal to you, works once, and expires on ${expires}.`,
    "After that you sign in with your email address and the password you choose.",
    "",
    "If you weren't expecting this invitation, you can ignore this email; no account is created",
    "unless you accept it.",
    "",
    `VEYRA Sales, on behalf of ${i.organizationName}`,
  ].join("\n");

  const e = escapeHtml;
  const note = i.personalMessage
    ? `<tr><td style="padding:0 32px 24px"><div style="border-left:3px solid #cdeee8;padding:8px 16px;color:#334155;font-style:italic">${e(
        i.personalMessage,
      ).replace(/\n/g, "<br>")}</div><div style="padding:6px 0 0 19px;color:#64748b;font-size:13px">${e(
        i.inviterName,
      )}</div></td></tr>`
    : "";
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(subject)}</title></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,'Segoe UI',Roboto,'Noto Sans',Arial,sans-serif;color:#0f172a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:32px 12px">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:10px;border:1px solid #e2e8f0">
<tr><td style="padding:28px 32px 8px;font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#0f766a;font-weight:600">VEYRA Sales</td></tr>
<tr><td style="padding:0 32px 8px;font-size:22px;font-weight:600;line-height:1.3">${
    i.reminder ? "Your invitation is still waiting" : `Join ${e(i.organizationName)}`
  }</td></tr>
<tr><td style="padding:8px 32px 24px;font-size:15px;line-height:1.6;color:#334155">${e(greeting)}<br><br>
<strong>${e(i.inviterName)}</strong> has invited you to join <strong>${e(i.organizationName)}</strong> on VEYRA Sales as <strong>${e(i.roleName)}</strong>.</td></tr>
${note}
<tr><td style="padding:0 32px 28px"><a href="${e(i.acceptUrl)}" style="display:inline-block;background:#0f766a;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 22px;border-radius:6px">Accept invitation</a></td></tr>
<tr><td style="padding:0 32px 24px;font-size:13px;line-height:1.6;color:#64748b">This link is personal to you, works once, and expires on ${e(
    expires,
  )}. After you accept, you sign in with your email address and the password you choose.<br><br>
Button not working? Paste this link into your browser:<br><span style="word-break:break-all;color:#0f766a">${e(
    i.acceptUrl,
  )}</span></td></tr>
<tr><td style="padding:16px 32px 24px;border-top:1px solid #e2e8f0;font-size:12px;line-height:1.6;color:#94a3b8">If you weren't expecting this invitation, you can ignore this email. No account is created unless you accept it.</td></tr>
</table>
</td></tr></table>
</body></html>`;
  return { subject, text, html };
}
