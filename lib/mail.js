const nodemailer = require("nodemailer");

function mailConfig() {
  const host = (process.env.SMTP_HOST || "").trim();
  const from = (process.env.SMTP_FROM || "").trim();
  const user = (process.env.SMTP_USER || "").trim();
  const pass = (process.env.SMTP_PASS || "").replace(/\s+/g, "");
  if (!host || !from || !user || !pass) {
    return {
      ready: false,
      reason: "SMTP_HOST, SMTP_FROM, SMTP_USER and SMTP_PASS are not all set",
    };
  }
  const port = Number(process.env.SMTP_PORT || 587);
  return {
    ready: true,
    host,
    port,
    secure: String(process.env.SMTP_SECURE || (port === 465 ? "true" : "false")) === "true",
    user,
    pass,
    from,
  };
}

async function sendReportEmail({ to, subject, text, pdf, filename }) {
  const config = mailConfig();
  if (!to) {
    return { status: "failed", detail: "Client has no email address" };
  }
  if (!config.ready) {
    return {
      status: "waiting_for_credentials",
      detail: "PDF saved. Add the Google mail settings in Vercel to send email.",
    };
  }

  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: { user: config.user, pass: config.pass },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  });

  try {
    await transporter.sendMail({
      from: config.from,
      to,
      subject,
      text,
      attachments: [{ filename, content: pdf }],
    });
    return { status: "sent", detail: `Sent to ${to}` };
  } catch (err) {
    return { status: "failed", detail: err.message || "Email send failed" };
  }
}

module.exports = { mailConfig, sendReportEmail };
