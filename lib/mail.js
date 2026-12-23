const nodemailer = require("nodemailer");

function fromAddress() {
  return (process.env.MAIL_FROM || process.env.SMTP_FROM || "").trim();
}

function recipientList(to) {
  const values = Array.isArray(to) ? to : String(to || "").split(/[\s,;]+/);
  const seen = new Set();
  const emails = [];
  for (const value of values) {
    const email = String(value || "").trim();
    const key = email.toLowerCase();
    if (!email || seen.has(key)) continue;
    seen.add(key);
    emails.push(email);
  }
  return emails;
}

function mailConfig() {
  const from = fromAddress();
  const resendKey = (process.env.RESEND_API_KEY || "").trim();
  if (resendKey && from) {
    return { ready: true, provider: "resend", from, resendKey };
  }

  const host = (process.env.SMTP_HOST || "").trim();
  const user = (process.env.SMTP_USER || "").trim();
  const pass = (process.env.SMTP_PASS || "").replace(/\s+/g, "");
  if (host && from && user && pass) {
    const port = Number(process.env.SMTP_PORT || 587);
    return {
      ready: true,
      provider: "smtp",
      host,
      port,
      secure: String(process.env.SMTP_SECURE || (port === 465 ? "true" : "false")) === "true",
      user,
      pass,
      from,
    };
  }

  return {
    ready: false,
    reason: "RESEND_API_KEY and MAIL_FROM are not set",
  };
}

async function sendWithResend(config, { to, subject, text, pdf, filename }) {
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.resendKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: config.from,
      to,
      subject,
      text,
      attachments: [
        {
          filename,
          content: Buffer.from(pdf).toString("base64"),
        },
      ],
    }),
    signal: AbortSignal.timeout(15000),
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = payload.message || payload.error || `Resend returned ${response.status}`;
    throw new Error(detail);
  }
  return payload;
}

async function sendWithSmtp(config, { to, subject, text, pdf, filename }) {
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: { user: config.user, pass: config.pass },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  });

  await transporter.sendMail({
    from: config.from,
    to,
    subject,
    text,
    attachments: [{ filename, content: pdf }],
  });
}

async function sendReportEmail({ to, subject, text, pdf, filename }) {
  const recipients = recipientList(to);
  const config = mailConfig();
  if (!recipients.length) {
    return { status: "failed", detail: "Client has no email address" };
  }
  if (!config.ready) {
    return {
      status: "waiting_for_credentials",
      detail: "PDF saved. Add RESEND_API_KEY and MAIL_FROM in Vercel to send email.",
    };
  }

  try {
    if (config.provider === "resend") {
      await sendWithResend(config, { to: recipients, subject, text, pdf, filename });
    } else {
      await sendWithSmtp(config, { to: recipients, subject, text, pdf, filename });
    }
    return { status: "sent", detail: `Sent to ${recipients.join(", ")}` };
  } catch (err) {
    return { status: "failed", detail: err.message || "Email send failed" };
  }
}

module.exports = { mailConfig, sendReportEmail, recipientList };
