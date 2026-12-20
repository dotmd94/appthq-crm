const nodemailer = require("nodemailer");

function mailConfig() {
  const host = (process.env.SMTP_HOST || "").trim();
  const from = (process.env.SMTP_FROM || "").trim();
  if (!host || !from) {
    return { ready: false, reason: "SMTP_HOST and SMTP_FROM are not set" };
  }
  return {
    ready: true,
    host,
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE || "false") === "true",
    user: (process.env.SMTP_USER || "").trim(),
    pass: process.env.SMTP_PASS || "",
    from,
  };
}

async function sendReportEmail({ to, subject, text, pdfPath, filename }) {
  const config = mailConfig();
  if (!to) {
    return { status: "failed", detail: "Client has no email address" };
  }
  if (!config.ready) {
    return {
      status: "waiting_for_credentials",
      detail: "PDF saved. Add SMTP_HOST, SMTP_FROM and any provider login to send email.",
    };
  }

  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: config.user ? { user: config.user, pass: config.pass } : undefined,
  });

  try {
    await transporter.sendMail({
      from: config.from,
      to,
      subject,
      text,
      attachments: [{ filename, path: pdfPath }],
    });
    return { status: "sent", detail: `Sent to ${to}` };
  } catch (err) {
    return { status: "failed", detail: err.message || "Email send failed" };
  }
}

module.exports = { mailConfig, sendReportEmail };
