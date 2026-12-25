const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const cookieParser = require("cookie-parser");

loadEnv(path.join(__dirname, ".env"));

const store = require("./lib/db");
const { writeHandoverPdf, writeCyclePdf } = require("./lib/pdf");
const { mailConfig, sendReportEmail, recipientList } = require("./lib/mail");
const {
  metaConfig,
  verifyChallenge,
  verifySignature,
  mapLeadFields,
  sydneyDateFromMeta,
  leadgenEvents,
  fetchLead,
  notesFromLead,
} = require("./lib/meta");

const PORT = Number(process.env.PORT || 3847);
const COOKIE = "ahq_session";

const app = express();
app.set("trust proxy", 1);
app.use((req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  next();
});
app.use(express.urlencoded({ extended: false }));
app.use(
  express.json({
    verify: (req, res, buf) => {
      req.rawBody = buf;
    },
  })
);
app.use(cookieParser());
app.use("/fonts", express.static(path.join(__dirname, "public", "fonts")));
app.use("/styles.css", express.static(path.join(__dirname, "public", "styles.css")));

const LISTS = {
  clientTypes: ["Real estate agent", "Property developer", "Both", "Other"],
  packages: ["10", "20", "50", "Custom"],
  clientStatuses: ["Active", "Paused", "Inactive"],
  qualification: ["New Enquiry", "Pre-Qualifying", "Qualified & Sent", "Not Qualified", "On Hold"],
  sources: ["Paid Ads", "Organic Search", "Website", "Social Media", "Referral", "Other", "Unknown"],
  feedback: [
    "Not updated",
    "Contacted",
    "Follow-up required",
    "Inspection / meeting arranged",
    "Not proceeding",
    "Converted",
  ],
};

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function options(list, selected) {
  return list
    .map((item) => `<option value="${esc(item)}"${item === selected ? " selected" : ""}>${esc(item)}</option>`)
    .join("");
}

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: store.onVercel() || process.env.NODE_ENV === "production",
  };
}

function route(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

async function signedIn(req) {
  const token = req.cookies[COOKIE];
  if (!token) return false;
  return Boolean(await store.one("SELECT token FROM sessions WHERE token = $1", [token]));
}

function requireAuth(req, res, next) {
  signedIn(req)
    .then((ok) => {
      if (ok) return next();
      if (req.path.startsWith("/api/")) return res.status(401).json({ error: "Sign in required" });
      return res.redirect("/login");
    })
    .catch(next);
}

function layout({ title, nav, body, flash }) {
  const links = [
    ["/", "Overview"],
    ["/leads", "Leads"],
    ["/clients", "Clients"],
    ["/reports", "Reports"],
  ];
  return `<!DOCTYPE html>
<html lang="en-AU">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)} · AppointmentHQ CRM</title>
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <header class="site-header">
    <a class="logo" href="/">appthq<span>.</span></a>
    <nav class="nav" aria-label="Primary">
      ${links
        .map(
          ([href, label]) =>
            `<a href="${href}"${nav === href ? ' aria-current="page"' : ""}>${label}</a>`
        )
        .join("")}
      <form method="post" action="/logout"><button class="btn btn-ghost btn-small" type="submit">Sign out</button></form>
    </nav>
  </header>
  <main class="wrap page">
    ${flash ? `<div class="flash ${flash.kind === "warn" ? "flash-warn" : "flash-ok"}">${esc(flash.text)}</div>` : ""}
    ${body}
  </main>
  <script>
    document.querySelectorAll("[data-worthy-choice]").forEach((group) => {
      const boxes = [...group.querySelectorAll('input[type="checkbox"]')];
      boxes.forEach((box) => {
        box.addEventListener("change", () => {
          if (!box.checked) return;
          boxes.forEach((other) => {
            if (other !== box) other.checked = false;
          });
        });
      });
    });
  </script>
</body>
</html>`;
}

function deleteButton(action, message) {
  return `<form class="inline-delete" method="post" action="${esc(action)}" onsubmit="return confirm(${esc(JSON.stringify(message))})">
    <button class="btn btn-ghost btn-small" type="submit">Delete</button>
  </form>`;
}

function takeFlash(req) {
  const flash = req.cookies.ahq_flash;
  if (!flash) return null;
  try {
    return JSON.parse(flash);
  } catch {
    return null;
  }
}

function setFlash(res, text, kind = "ok") {
  res.cookie("ahq_flash", JSON.stringify({ text, kind }), { ...cookieOptions(), maxAge: 8000 });
}

function clearFlash(res) {
  res.clearCookie("ahq_flash");
}

function displayDate(iso) {
  if (!iso) return "—";
  const [y, m, d] = String(iso).split("-");
  if (!y || !m || !d) return iso;
  return `${d}/${m}/${y}`;
}

function isoDate(value) {
  if (!value) return "";
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const year = value.getUTCFullYear();
    const month = String(value.getUTCMonth() + 1).padStart(2, "0");
    const day = String(value.getUTCDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }
  return String(value).slice(0, 10);
}

function badge(value) {
  const kind = value === "Yes" ? "yes" : value === "No" ? "no" : "pending";
  return `<span class="badge badge-${kind}">${esc(value || "Pending")}</span>`;
}

function worthyValue(value) {
  const values = Array.isArray(value) ? value : [value];
  const chosen = values.map((item) => String(item || "")).filter((item) => item === "Yes" || item === "No");
  return chosen.length ? chosen[chosen.length - 1] : "Pending";
}

function leadForm(lead = {}, clients) {
  const clientOptions = [`<option value="">Unassigned</option>`]
    .concat(
      clients.map(
        (c) =>
          `<option value="${c.id}"${Number(lead.client_id) === Number(c.id) ? " selected" : ""}>${esc(c.company_name)}</option>`
      )
    )
    .join("");
  return `
    <div class="form-grid">
      <label>Buyer Name<input name="buyer_name" required value="${esc(lead.buyer_name || "")}"></label>
      <label>Appointment ID<input name="appointment_id" value="${esc(lead.appointment_id || "")}" placeholder="Assigned automatically if left blank"></label>
      <label>Email Address<input name="email" type="email" value="${esc(lead.email || "")}"></label>
      <label>Phone Number<input name="phone" value="${esc(lead.phone || "")}"></label>
      <label>Date Received<input name="date_received" type="date" value="${esc(lead.date_received || store.todaySydney())}"></label>
      <label>Date Sent<input name="date_sent" type="date" value="${esc(lead.date_sent || "")}"></label>
      <label>Preferred Location<input name="preferred_location" value="${esc(lead.preferred_location || "")}"></label>
      <label>Buyer Budget<input name="buyer_budget" value="${esc(lead.buyer_budget || "")}"></label>
      <label>Property Type<input name="property_type" value="${esc(lead.property_type || "")}"></label>
      <label>Finance Position<input name="finance_position" value="${esc(lead.finance_position || "")}"></label>
      <label>Buying Timeframe<input name="buying_timeframe" value="${esc(lead.buying_timeframe || "")}"></label>
      <label>Lead Source (if known)<select name="lead_source"><option value="">Unknown</option>${options(LISTS.sources, lead.lead_source)}</select></label>
      <label>Qualification Status<select name="qualification_status">${options(LISTS.qualification, lead.qualification_status || "New Enquiry")}</select></label>
      <div class="span-2 worthy-choice" data-worthy-choice>
        <span>Appointment-worthy</span>
        <label class="check"><input type="checkbox" name="meets_client_brief" value="Yes"${lead.meets_client_brief === "Yes" ? " checked" : ""}> Yes</label>
        <label class="check"><input type="checkbox" name="meets_client_brief" value="No"${lead.meets_client_brief === "No" ? " checked" : ""}> No</label>
      </div>
      <label>Client / Company Assigned<select name="client_id">${clientOptions}</select></label>
      <label>Client Feedback / Outcome<select name="client_feedback">${options(LISTS.feedback, lead.client_feedback || "Not updated")}</select></label>
    </div>
    <label>Call Notes / Enquiry Details<textarea name="call_notes">${esc(lead.call_notes || "")}</textarea></label>
    <label>Follow-up / Next Step<textarea name="follow_up">${esc(lead.follow_up || "")}</textarea></label>
  `;
}

function clientForm(client = {}) {
  return `
    <div class="form-grid">
      <label>Client / Company Name<input name="company_name" required value="${esc(client.company_name || "")}"></label>
      <label>Client Type<select name="client_type">${options(LISTS.clientTypes, client.client_type || "Real estate agent")}</select></label>
      <label>Package<select name="package">${options(LISTS.packages, client.package || "10")}</select></label>
      <label>Monthly Target<input name="monthly_target" type="number" min="0" value="${esc(client.monthly_target ?? 10)}"></label>
      <label>Contact Name<input name="contact_name" value="${esc(client.contact_name || "")}"></label>
      <label>Email<input name="email" type="email" value="${esc(client.email || "")}"></label>
      <label class="span-2">Report emails<textarea name="report_emails" placeholder="One email per line. Every address here receives the PDF reports.">${esc(client.report_emails || client.email || "")}</textarea></label>
      <label>Phone<input name="phone" value="${esc(client.phone || "")}"></label>
      <label>Status<select name="status">${options(LISTS.clientStatuses, client.status || "Active")}</select></label>
      <label>Billing cycle start<input name="billing_start_date" type="date" value="${esc(client.billing_start_date || store.todaySydney())}"></label>
      <label>Facebook Page ID<input name="facebook_page_id" inputmode="numeric" value="${esc(client.facebook_page_id || "")}" placeholder="From this client's own Facebook Page"></label>
      <label>Facebook Page access token<input name="facebook_page_access_token" type="password" value="" placeholder="${client.facebook_page_access_token ? "Saved. Leave blank to keep the current token." : "Needed to read this Page's leads"}" autocomplete="new-password"></label>
    </div>
    <p class="help">Meta leads from this Facebook Page are assigned to this client automatically. Use the Page ID and a Page token from the client's own Facebook account.</p>
    <h2>Buyer brief</h2>
    <p class="help">The criteria AppointmentHQ checks before a lead is marked appointment-worthy.</p>
    <div class="form-grid">
      <label>Budget<input name="brief_budget" value="${esc(client.brief_budget || "")}"></label>
      <label>Location<input name="brief_location" value="${esc(client.brief_location || "")}"></label>
      <label>Finance position<input name="brief_finance" value="${esc(client.brief_finance || "")}"></label>
      <label>Timing<input name="brief_timeframe" value="${esc(client.brief_timeframe || "")}"></label>
      <label>Property type<input name="brief_property_type" value="${esc(client.brief_property_type || "")}"></label>
    </div>
    <label>Client profile notes<textarea name="profile_notes">${esc(client.profile_notes || "")}</textarea></label>
  `;
}

function readLeadBody(body) {
  return {
    buyer_name: (body.buyer_name || "").trim(),
    appointment_id: (body.appointment_id || "").trim(),
    email: (body.email || "").trim(),
    phone: (body.phone || "").trim(),
    date_received: body.date_received || store.todaySydney(),
    date_sent: body.date_sent || null,
    preferred_location: (body.preferred_location || "").trim(),
    buyer_budget: (body.buyer_budget || "").trim(),
    property_type: (body.property_type || "").trim(),
    finance_position: (body.finance_position || "").trim(),
    buying_timeframe: (body.buying_timeframe || "").trim(),
    lead_source: body.lead_source || "Unknown",
    qualification_status: body.qualification_status || "New Enquiry",
    meets_client_brief: worthyValue(body.meets_client_brief),
    client_id: body.client_id ? Number(body.client_id) : null,
    client_feedback: body.client_feedback || "Not updated",
    call_notes: (body.call_notes || "").trim(),
    follow_up: (body.follow_up || "").trim(),
  };
}

function parseEmails(value) {
  return recipientList(value).filter((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
}

function clientRecipients(client = {}) {
  const listed = parseEmails(client.report_emails || "");
  if (listed.length) return listed;
  return parseEmails(client.email || "");
}

async function clientForMetaPage(pageId) {
  if (!pageId) return null;
  return store.one(
    "SELECT id, company_name, facebook_page_id, facebook_page_access_token FROM clients WHERE facebook_page_id = $1",
    [pageId]
  );
}

async function saveMetaLead(event, fallbackToken) {
  const existing = await store.one("SELECT id FROM leads WHERE meta_lead_id = $1", [event.leadgenId]);
  if (existing) return existing.id;
  const client = await clientForMetaPage(event.pageId);
  const accessToken = (client?.facebook_page_access_token || fallbackToken || "").trim();
  if (!accessToken) throw new Error(`No Facebook Page token is available for Page ${event.pageId || "unknown"}.`);
  const lead = await fetchLead(event.leadgenId, accessToken);
  const { mapped, extras } = mapLeadFields(lead.field_data || []);
  const appointmentId = await store.nextAppointmentId();
  const stamp = store.nowIso();
  const buyerName = mapped.buyer_name || `Meta lead ${event.leadgenId.slice(-6)}`;
  if (!client) extras.unshift(`No CRM client matched Facebook Page ID ${event.pageId || "unknown"}.`);
  try {
    const row = await store.one(
      `INSERT INTO leads (
        appointment_id, buyer_name, client_id, date_received, date_sent, email, phone,
        preferred_location, buyer_budget, property_type, finance_position, buying_timeframe,
        qualification_status, meets_client_brief, call_notes, lead_source, client_feedback,
        follow_up, meta_lead_id, created_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
      RETURNING id`,
      [
        appointmentId,
        buyerName,
        client ? client.id : null,
        sydneyDateFromMeta(lead.created_time) || store.todaySydney(),
        null,
        mapped.email,
        mapped.phone,
        mapped.preferred_location,
        mapped.buyer_budget,
        mapped.property_type,
        mapped.finance_position,
        mapped.buying_timeframe,
        "New Enquiry",
        "Pending",
        notesFromLead({ form_id: lead.form_id || event.formId, ad_id: lead.ad_id || event.adId }, extras),
        "Paid Ads",
        "Not updated",
        "",
        event.leadgenId,
        stamp,
        stamp,
      ]
    );
    return row.id;
  } catch (err) {
    const duplicate = await store.one("SELECT id FROM leads WHERE meta_lead_id = $1", [event.leadgenId]);
    if (duplicate) return duplicate.id;
    throw err;
  }
}

function mailNote(mail, recipients) {
  if (mail.status === "sent") return `Report emailed to ${recipients.join(", ")}.`;
  if (mail.status === "waiting_for_credentials") return "PDF generated. Email is waiting for Resend.";
  return `PDF generated. Email did not send: ${mail.detail}`;
}

function readClientBody(body) {
  const pack = body.package || "10";
  const target = body.monthly_target === "" || body.monthly_target == null ? Number(pack) || 0 : Number(body.monthly_target);
  const recipients = parseEmails(body.report_emails || body.email || "");
  const primary = (body.email || "").trim() || recipients[0] || "";
  return {
    company_name: (body.company_name || "").trim(),
    client_type: body.client_type || "Real estate agent",
    package: pack,
    monthly_target: Number.isFinite(target) ? target : 0,
    contact_name: (body.contact_name || "").trim(),
    email: primary,
    report_emails: recipients.join("\n"),
    phone: (body.phone || "").trim(),
    status: body.status || "Active",
    billing_start_date: body.billing_start_date || store.todaySydney(),
    facebook_page_id: String(body.facebook_page_id || "").trim(),
    facebook_page_access_token: String(body.facebook_page_access_token || "").trim(),
    brief_budget: (body.brief_budget || "").trim(),
    brief_location: (body.brief_location || "").trim(),
    brief_finance: (body.brief_finance || "").trim(),
    brief_timeframe: (body.brief_timeframe || "").trim(),
    brief_property_type: (body.brief_property_type || "").trim(),
    profile_notes: (body.profile_notes || "").trim(),
  };
}

async function createHandover(leadId) {
  const lead = await store.leadById(leadId);
  const client = lead && lead.client_id ? await store.clientById(lead.client_id) : null;
  if (!lead || !client) throw new Error("Assign the lead to a client before generating a handover report.");
  const recipients = clientRecipients(client);
  const filename = `handover-${lead.appointment_id || lead.id}.pdf`;
  const pdf = await writeHandoverPdf({ client: { ...client, email: recipients.join(", ") || client.email }, lead });
  const mail = await sendReportEmail({
    to: recipients,
    subject: `AppointmentHQ qualified appointment ${lead.appointment_id || ""}`.trim(),
    text: `A qualified buyer appointment has been assigned to ${client.company_name}. The PDF report is attached.`,
    pdf,
    filename,
  });
  const row = await store.one(
    `INSERT INTO reports (kind, client_id, lead_id, pdf_bytes, filename, email_to, email_status, email_detail, created_at)
     VALUES ('handover', $1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id`,
    [client.id, lead.id, pdf, filename, recipients.join(", "), mail.status, mail.detail, store.nowIso()]
  );
  return { reportId: Number(row.id), mail, pdf, recipients };
}

async function sendLeadReport(leadId) {
  const lead = await store.leadById(leadId);
  if (!lead) throw new Error("Lead not found");
  if (!lead.client_id) throw new Error("Assign the lead to a client before sending the report.");
  if (lead.meets_client_brief !== "Yes") throw new Error("Mark the lead appointment-worthy before sending the report.");
  if (lead.qualification_status !== "Qualified & Sent" || !lead.date_sent) {
    await store.query(
      `UPDATE leads SET date_sent = COALESCE(NULLIF(date_sent, ''), $1), qualification_status = 'Qualified & Sent', updated_at = $2 WHERE id = $3`,
      [store.todaySydney(), store.nowIso(), leadId]
    );
  }
  return createHandover(leadId);
}

async function createCycleReport(clientId, cycle) {
  const client = await store.clientById(clientId);
  if (!client) throw new Error("Client not found");
  const leads = await store.leadsForClientCycle(client.id, cycle.start, cycle.end);
  const recipients = clientRecipients(client);
  const filename = `cycle-${client.id}-${cycle.start}.pdf`;
  const pdf = await writeCyclePdf({ client: { ...client, email: recipients.join(", ") || client.email }, cycle, leads, sentCount: leads.length });
  const mail = await sendReportEmail({
    to: recipients,
    subject: `AppointmentHQ cycle report ${cycle.start} to ${cycle.end}`,
    text: `Attached is the AppointmentHQ report of qualified appointments sent to ${client.company_name} from ${cycle.start} to ${cycle.end}.`,
    pdf,
    filename,
  });
  const row = await store.one(
    `INSERT INTO reports (kind, client_id, cycle_start, cycle_end, pdf_bytes, filename, email_to, email_status, email_detail, created_at)
     VALUES ('cycle', $1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id`,
    [client.id, cycle.start, cycle.end, pdf, filename, recipients.join(", "), mail.status, mail.detail, store.nowIso()]
  );
  return { reportId: Number(row.id), mail, pdf, count: leads.length, recipients };
}

async function sendDueCycleReports() {
  const clients = await store.query("SELECT * FROM clients WHERE status = 'Active'");
  for (const client of clients) {
    for (const cycle of store.completedCycles(client.billing_start_date)) {
      const existing = await store.one(
        "SELECT id FROM reports WHERE kind = 'cycle' AND client_id = $1 AND cycle_start = $2 AND cycle_end = $3",
        [client.id, cycle.start, cycle.end]
      );
      if (!existing) await createCycleReport(client.id, cycle);
    }
  }
}

app.use(
  route(async (req, res, next) => {
    await store.init();
    next();
  })
);

async function runCycleCron(req, res) {
  const secret = (process.env.CRON_SECRET || "").trim();
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).send("Unauthorized");
  }
  await sendDueCycleReports();
  res.json({ ok: true });
}

app.get("/api/cron/cycle-reports", route(runCycleCron));
app.post("/api/cron/cycle-reports", route(runCycleCron));

app.get("/api/meta/leads", (req, res) => {
  const config = metaConfig();
  if (!config.verifyToken) return res.status(503).send("Meta webhook is not configured.");
  const challenge = verifyChallenge(req.query, config.verifyToken);
  if (!challenge) return res.status(403).send("Verification failed.");
  res.status(200).type("text/plain").send(challenge);
});

app.post(
  "/api/meta/leads",
  route(async (req, res) => {
    const config = metaConfig();
    if (!config.ready) return res.status(503).send("Meta webhook is not configured.");
    if (!verifySignature(req.rawBody, req.get("x-hub-signature-256"), config.appSecret)) {
      return res.status(401).send("Invalid signature.");
    }
    const events = leadgenEvents(req.body);
    for (const event of events) {
      await saveMetaLead(event, config.pageAccessToken);
    }
    res.status(200).json({ ok: true });
  })
);

app.get(
  "/login",
  route(async (req, res) => {
    if (await signedIn(req)) return res.redirect("/");
    const flash = takeFlash(req);
    clearFlash(res);
    res.send(`<!DOCTYPE html>
<html lang="en-AU">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sign in · AppointmentHQ CRM</title>
  <link rel="stylesheet" href="/styles.css">
</head>
<body class="login-shell">
  <form class="login-card form" method="post" action="/login">
    <a class="logo" href="/login">appthq<span>.</span></a>
    <p class="eyebrow">Internal CRM</p>
    <h1>Staff sign in</h1>
    <p class="lede">One shared login for the AppointmentHQ team.</p>
    ${flash ? `<div class="flash flash-warn">${esc(flash.text)}</div>` : ""}
    <label>Password<input name="password" type="password" required autofocus></label>
    <button class="btn btn-primary" type="submit">Sign in</button>
  </form>
</body>
</html>`);
  })
);

app.post(
  "/login",
  route(async (req, res) => {
    const password = req.body.password || "";
    if (!store.verifyPassword(password, await store.getSetting("password_hash"))) {
      setFlash(res, "That password is not correct.", "warn");
      return res.redirect("/login");
    }
    const token = crypto.randomBytes(24).toString("hex");
    await store.query("INSERT INTO sessions (token, created_at) VALUES ($1, $2)", [token, store.nowIso()]);
    res.cookie(COOKIE, token, cookieOptions());
    res.redirect("/");
  })
);

app.post(
  "/logout",
  route(async (req, res) => {
    const token = req.cookies[COOKIE];
    if (token) await store.query("DELETE FROM sessions WHERE token = $1", [token]);
    res.clearCookie(COOKIE);
    res.redirect("/login");
  })
);

app.use(requireAuth);

app.get(
  "/",
  route(async (req, res) => {
    const flash = takeFlash(req);
    clearFlash(res);
    const leads = Number((await store.one("SELECT COUNT(*)::int AS n FROM leads")).n);
    const worthy = Number((await store.one("SELECT COUNT(*)::int AS n FROM leads WHERE meets_client_brief = 'Yes'")).n);
    const clients = Number((await store.one("SELECT COUNT(*)::int AS n FROM clients WHERE status = 'Active'")).n);
    const waiting = Number(
      (await store.one("SELECT COUNT(*)::int AS n FROM reports WHERE email_status = 'waiting_for_credentials'")).n
    );
    const recent = await store.query(
      `SELECT leads.*, clients.company_name AS client_name
       FROM leads LEFT JOIN clients ON clients.id = leads.client_id
       ORDER BY leads.updated_at DESC LIMIT 8`
    );
    const mail = mailConfig();
    const meta = metaConfig();
    res.send(
      layout({
        title: "Overview",
        nav: "/",
        flash,
        body: `
        <div class="page-head">
          <div>
            <p class="eyebrow">AppointmentHQ</p>
            <h1>Lead desk</h1>
            <p class="lede">Add buyer details, mark who is appointment-worthy, assign qualified leads to clients, and send the PDF reports.</p>
          </div>
          <div class="row-actions">
            <a class="btn btn-primary" href="/leads/new">Add lead</a>
            <a class="btn btn-ghost" href="/clients/new">Add client</a>
          </div>
        </div>
        ${mail.ready ? "" : `<div class="flash flash-warn">Email is not configured yet. Reports still generate as PDFs and stay ready to send once Resend is connected.</div>`}
        ${meta.ready ? `<div class="flash flash-ok">Meta Lead Ads intake is connected. New Instant Form leads are assigned to the client whose Facebook Page ID matches.</div>` : `<div class="flash flash-warn">Meta Lead Ads intake is waiting for the Meta app credentials. Until then, add those leads by hand.</div>`}
        <div class="stats">
          <div class="stat"><strong>${leads}</strong><span>Leads</span></div>
          <div class="stat"><strong>${worthy}</strong><span>Appointment-worthy</span></div>
          <div class="stat"><strong>${clients}</strong><span>Active clients</span></div>
          <div class="stat"><strong>${waiting}</strong><span>Reports waiting on email</span></div>
        </div>
        <section class="panel">
          <h2>Recent leads</h2>
          ${leadTable(recent)}
        </section>
      `,
      })
    );
  })
);

function leadTable(rows) {
  if (!rows.length) return `<p class="muted">No leads yet.</p>`;
  return `<table>
    <thead><tr><th>Appointment</th><th>Buyer</th><th>Status</th><th>Worthy</th><th>Client</th><th></th></tr></thead>
    <tbody>
      ${rows
        .map(
          (lead) => `<tr>
            <td><a href="/leads/${lead.id}">${esc(lead.appointment_id || "—")}</a></td>
            <td><a href="/leads/${lead.id}">${esc(lead.buyer_name)}</a><div class="muted">${esc(lead.phone || "")}</div></td>
            <td>${esc(lead.qualification_status)}</td>
            <td>${badge(lead.meets_client_brief)}</td>
            <td>${esc(lead.client_name || "Unassigned")}</td>
            <td class="cell-actions">
              <div class="row-actions">
                <a class="btn btn-ghost btn-small" href="/leads/${lead.id}">Edit</a>
                ${deleteButton(`/leads/${lead.id}/delete`, `Delete lead ${lead.buyer_name}? This also removes its call notes and reports.`)}
              </div>
            </td>
          </tr>`
        )
        .join("")}
    </tbody>
  </table>`;
}

app.get(
  "/leads",
  route(async (req, res) => {
    const flash = takeFlash(req);
    clearFlash(res);
    const rows = await store.query(
      `SELECT leads.*, clients.company_name AS client_name
       FROM leads LEFT JOIN clients ON clients.id = leads.client_id
       ORDER BY leads.date_received DESC, leads.id DESC`
    );
    res.send(
      layout({
        title: "Leads",
        nav: "/leads",
        flash,
        body: `
        <div class="page-head">
          <div><p class="eyebrow">Lead Database</p><h1>Leads</h1></div>
          <a class="btn btn-primary" href="/leads/new">Add lead</a>
        </div>
        ${metaConfig().ready ? `<p class="help">Meta Lead Ads submissions are added automatically as Paid Ads, New Enquiry, and appointment-worthy Pending, and assigned to the client whose Facebook Page ID matches.</p>` : ""}
        <section class="panel">${leadTable(rows)}</section>
      `,
      })
    );
  })
);

app.get(
  "/leads/new",
  route(async (req, res) => {
    const clients = await store.query("SELECT id, company_name FROM clients ORDER BY company_name");
    res.send(
      layout({
        title: "Add lead",
        nav: "/leads",
        body: `
        <div class="page-head"><div><p class="eyebrow">Lead Database</p><h1>Add lead</h1></div></div>
        <form class="panel form" method="post" action="/leads">
          ${leadForm({}, clients)}
          <p class="help">Save and send report emails the assigned client as soon as the lead is appointment-worthy.</p>
          <div class="form-actions">
            <button class="btn btn-primary" type="submit">Save lead</button>
            <button class="btn btn-ghost" type="submit" name="intent" value="send">Save and send report</button>
          </div>
        </form>
      `,
      })
    );
  })
);

app.post(
  "/leads",
  route(async (req, res) => {
    const data = readLeadBody(req.body);
    if (!data.buyer_name) {
      setFlash(res, "Buyer name is required.", "warn");
      return res.redirect("/leads/new");
    }
    const appointmentId = data.appointment_id || (await store.nextAppointmentId());
    const stamp = store.nowIso();
    const row = await store.one(
      `INSERT INTO leads (
        appointment_id, buyer_name, client_id, date_received, date_sent, email, phone,
        preferred_location, buyer_budget, property_type, finance_position, buying_timeframe,
        qualification_status, meets_client_brief, call_notes, lead_source, client_feedback,
        follow_up, created_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
      RETURNING id`,
      [
        appointmentId,
        data.buyer_name,
        data.client_id,
        data.date_received,
        data.date_sent,
        data.email,
        data.phone,
        data.preferred_location,
        data.buyer_budget,
        data.property_type,
        data.finance_position,
        data.buying_timeframe,
        data.qualification_status,
        data.meets_client_brief,
        data.call_notes,
        data.lead_source,
        data.client_feedback,
        data.follow_up,
        stamp,
        stamp,
      ]
    );
    if (req.body.intent === "send") {
      try {
        const result = await sendLeadReport(row.id);
        setFlash(
          res,
          `Lead saved. ${mailNote(result.mail, result.recipients)}`,
          result.mail.status === "sent" ? "ok" : "warn"
        );
      } catch (err) {
        setFlash(res, `Lead saved. ${err.message}`, "warn");
      }
      return res.redirect(`/leads/${row.id}`);
    }
    setFlash(res, "Lead saved.");
    res.redirect(`/leads/${row.id}`);
  })
);

app.get(
  "/leads/:id",
  route(async (req, res) => {
    const lead = await store.leadById(Number(req.params.id));
    if (!lead) return res.status(404).send("Lead not found");
    const flash = takeFlash(req);
    clearFlash(res);
    const clients = await store.query(
      "SELECT id, company_name FROM clients WHERE status != 'Inactive' ORDER BY company_name"
    );
    const calls = await store.query("SELECT * FROM calls WHERE lead_id = $1 ORDER BY called_at DESC, id DESC", [lead.id]);
    const reports = await store.query(
      "SELECT id, email_status FROM reports WHERE lead_id = $1 ORDER BY id DESC",
      [lead.id]
    );
    res.send(
      layout({
        title: lead.buyer_name,
        nav: "/leads",
        flash,
        body: `
        <div class="page-head">
          <div>
            <p class="eyebrow">${esc(lead.appointment_id || "Lead")}</p>
            <h1>${esc(lead.buyer_name)}</h1>
            <p class="lede">${esc(lead.qualification_status)} · Appointment-worthy: ${esc(lead.meets_client_brief)} · ${esc(lead.client_name || "Unassigned")}</p>
            <p class="help">Edit any lead detail below, then save.</p>
          </div>
          <div class="row-actions">
            <form method="post" action="/leads/${lead.id}/send-report">
              <button class="btn btn-primary" type="submit">Send lead report</button>
            </form>
            ${deleteButton(`/leads/${lead.id}/delete`, `Delete lead ${lead.buyer_name}? This also removes its call notes and reports.`)}
          </div>
        </div>
        <div class="grid-2">
          <form class="panel form" method="post" action="/leads/${lead.id}">
            ${leadForm(lead, clients)}
            <div class="form-actions"><button class="btn btn-primary" type="submit">Save lead changes</button></div>
          </form>
          <div class="stack">
            <section class="panel form">
              <h2>Assign and send</h2>
              <p class="help">Assigning a worthy lead sets Date Sent, marks it Qualified &amp; Sent, writes the PDF, and emails the client.</p>
              <form method="post" action="/leads/${lead.id}/assign" class="form">
                <label>Client<select name="client_id" required>
                  <option value="">Choose a client</option>
                  ${clients.map((c) => `<option value="${c.id}"${Number(lead.client_id) === Number(c.id) ? " selected" : ""}>${esc(c.company_name)}</option>`).join("")}
                </select></label>
                <div class="form-actions">
                  <button class="btn btn-primary" type="submit">Assign lead and send report</button>
                </div>
              </form>
              <form method="post" action="/leads/${lead.id}/send-report">
                <button class="btn btn-ghost" type="submit">Send lead report</button>
              </form>
              ${
                reports.length
                  ? `<p class="help">Latest handover: <a href="/reports/${reports[0].id}/pdf">Open PDF</a> · ${esc(reports[0].email_status)}</p>`
                  : ""
              }
            </section>
            <section class="panel form">
              <h2>Call notes</h2>
              <p class="help">Add call details as the conversation happens. Notes also update the lead call summary.</p>
              <form method="post" action="/leads/${lead.id}/calls" class="form" id="call-form">
                <label>Call notes<textarea name="notes" required placeholder="What the buyer said"></textarea></label>
                <label>Outcome<input name="outcome" placeholder="For example, inspection booked"></label>
                <button class="btn btn-primary" type="submit">Save call</button>
              </form>
              <div class="call-list" id="call-list">
                ${
                  calls.length
                    ? calls
                        .map(
                          (call) => `<article class="call"><time>${esc(call.called_at)}</time><p>${esc(call.notes)}</p>${
                            call.outcome ? `<p class="muted">${esc(call.outcome)}</p>` : ""
                          }</article>`
                        )
                        .join("")
                    : `<p class="muted">No calls recorded yet.</p>`
                }
              </div>
            </section>
          </div>
        </div>
      `,
      })
    );
  })
);

app.post(
  "/leads/:id",
  route(async (req, res) => {
    const id = Number(req.params.id);
    const lead = await store.leadById(id);
    if (!lead) return res.status(404).send("Lead not found");
    const data = readLeadBody(req.body);
    await store.query(
      `UPDATE leads SET
        appointment_id = $1, buyer_name = $2, client_id = $3, date_received = $4, date_sent = $5, email = $6, phone = $7,
        preferred_location = $8, buyer_budget = $9, property_type = $10, finance_position = $11, buying_timeframe = $12,
        qualification_status = $13, meets_client_brief = $14, call_notes = $15, lead_source = $16, client_feedback = $17,
        follow_up = $18, updated_at = $19
       WHERE id = $20`,
      [
        data.appointment_id || lead.appointment_id,
        data.buyer_name || lead.buyer_name,
        data.client_id,
        data.date_received,
        data.date_sent,
        data.email,
        data.phone,
        data.preferred_location,
        data.buyer_budget,
        data.property_type,
        data.finance_position,
        data.buying_timeframe,
        data.qualification_status,
        data.meets_client_brief,
        data.call_notes,
        data.lead_source,
        data.client_feedback,
        data.follow_up,
        store.nowIso(),
        id,
      ]
    );
    setFlash(res, "Lead updated.");
    res.redirect(`/leads/${id}`);
  })
);

app.post(
  "/leads/:id/calls",
  route(async (req, res) => {
    const id = Number(req.params.id);
    const lead = await store.leadById(id);
    if (!lead) return res.status(404).send("Lead not found");
    const notes = (req.body.notes || "").trim();
    const outcome = (req.body.outcome || "").trim();
    if (!notes) {
      setFlash(res, "Add the call notes before saving.", "warn");
      return res.redirect(`/leads/${id}`);
    }
    const calledAt = new Date().toLocaleString("en-AU", { timeZone: "Australia/Sydney" });
    await store.query("INSERT INTO calls (lead_id, called_at, notes, outcome, created_at) VALUES ($1, $2, $3, $4, $5)", [
      id,
      calledAt,
      notes,
      outcome,
      store.nowIso(),
    ]);
    const summary = [lead.call_notes, `${calledAt}: ${notes}${outcome ? ` (${outcome})` : ""}`].filter(Boolean).join("\n");
    await store.query(
      "UPDATE leads SET call_notes = $1, follow_up = COALESCE(NULLIF($2, ''), follow_up), updated_at = $3 WHERE id = $4",
      [summary, outcome, store.nowIso(), id]
    );
    setFlash(res, "Call saved.");
    res.redirect(`/leads/${id}`);
  })
);

app.post(
  "/leads/:id/delete",
  route(async (req, res) => {
    const id = Number(req.params.id);
    const lead = await store.leadById(id);
    if (!lead) {
      setFlash(res, "That lead is already deleted.", "warn");
      return res.redirect("/leads");
    }
    await store.query("DELETE FROM reports WHERE lead_id = $1", [id]);
    await store.query("DELETE FROM calls WHERE lead_id = $1", [id]);
    await store.query("DELETE FROM leads WHERE id = $1", [id]);
    setFlash(res, `Lead ${lead.buyer_name} deleted.`);
    res.redirect("/leads");
  })
);

app.post(
  "/leads/:id/assign",
  route(async (req, res) => {
    const id = Number(req.params.id);
    const lead = await store.leadById(id);
    if (!lead) return res.status(404).send("Lead not found");
    const clientId = Number(req.body.client_id);
    const client = await store.clientById(clientId);
    if (!client) {
      setFlash(res, "Choose a client before assigning.", "warn");
      return res.redirect(`/leads/${id}`);
    }
    if (lead.meets_client_brief !== "Yes") {
      setFlash(res, "Mark the lead appointment-worthy before assigning it.", "warn");
      return res.redirect(`/leads/${id}`);
    }
    const sent = lead.date_sent || store.todaySydney();
    await store.query(
      `UPDATE leads SET client_id = $1, date_sent = $2, qualification_status = 'Qualified & Sent', updated_at = $3 WHERE id = $4`,
      [client.id, sent, store.nowIso(), id]
    );
    try {
      const result = await createHandover(id);
      setFlash(
        res,
        `Lead assigned to ${client.company_name}. ${mailNote(result.mail, result.recipients)}`,
        result.mail.status === "sent" ? "ok" : "warn"
      );
    } catch (err) {
      setFlash(res, err.message, "warn");
    }
    res.redirect(`/leads/${id}`);
  })
);

app.post(
  "/leads/:id/send-report",
  route(async (req, res) => {
    const id = Number(req.params.id);
    try {
      const result = await sendLeadReport(id);
      setFlash(res, mailNote(result.mail, result.recipients), result.mail.status === "sent" ? "ok" : "warn");
    } catch (err) {
      setFlash(res, err.message, "warn");
    }
    res.redirect(`/leads/${id}`);
  })
);

app.get(
  "/clients",
  route(async (req, res) => {
    const flash = takeFlash(req);
    clearFlash(res);
    const rows = await store.query("SELECT * FROM clients ORDER BY company_name");
    res.send(
      layout({
        title: "Clients",
        nav: "/clients",
        flash,
        body: `
        <div class="page-head">
          <div><p class="eyebrow">Client Database</p><h1>Clients</h1></div>
          <a class="btn btn-primary" href="/clients/new">Add client</a>
        </div>
        <section class="panel">
          ${
            rows.length
              ? `<table><thead><tr><th>Client</th><th>Package</th><th>Target</th><th>Status</th><th>Cycle start</th><th></th></tr></thead><tbody>
                ${rows
                  .map(
                    (c) => `<tr>
                      <td><a href="/clients/${c.id}">${esc(c.company_name)}</a><div class="muted">${esc(c.contact_name || "")}${c.facebook_page_id ? ` · Page ${esc(c.facebook_page_id)}` : ""}</div></td>
                      <td>${esc(c.package || "—")}</td>
                      <td>${esc(c.monthly_target ?? "—")}</td>
                      <td>${esc(c.status)}</td>
                      <td>${esc(displayDate(c.billing_start_date))}</td>
                      <td class="cell-actions">
                        <div class="row-actions">
                          <a class="btn btn-ghost btn-small" href="/clients/${c.id}">Edit</a>
                          ${deleteButton(`/clients/${c.id}/delete`, `Delete client ${c.company_name}? Assigned leads will be kept and marked unassigned.`)}
                        </div>
                      </td>
                    </tr>`
                  )
                  .join("")}
              </tbody></table>`
              : `<p class="muted">No clients yet.</p>`
          }
        </section>
      `,
      })
    );
  })
);

app.get("/clients/new", (req, res) => {
  res.send(
    layout({
      title: "Add client",
      nav: "/clients",
      body: `
        <div class="page-head"><div><p class="eyebrow">Client Database</p><h1>Add client</h1></div></div>
        <form class="panel form" method="post" action="/clients">
          ${clientForm({})}
          <div class="form-actions"><button class="btn btn-primary" type="submit">Save client</button></div>
        </form>
      `,
    })
  );
});

app.post(
  "/clients",
  route(async (req, res) => {
    const data = readClientBody(req.body);
    if (!data.company_name) {
      setFlash(res, "Client / company name is required.", "warn");
      return res.redirect("/clients/new");
    }
    if (data.facebook_page_id && !/^\d+$/.test(data.facebook_page_id)) {
      setFlash(res, "Facebook Page ID should contain numbers only.", "warn");
      return res.redirect("/clients/new");
    }
    try {
      const row = await store.one(
        `INSERT INTO clients (
          company_name, client_type, package, monthly_target, contact_name, email, report_emails, phone, status,
          billing_start_date, brief_budget, brief_location, brief_finance, brief_timeframe,
          brief_property_type, profile_notes, facebook_page_id, facebook_page_access_token, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
        RETURNING id`,
        [
          data.company_name,
          data.client_type,
          data.package,
          data.monthly_target,
          data.contact_name,
          data.email,
          data.report_emails,
          data.phone,
          data.status,
          data.billing_start_date,
          data.brief_budget,
          data.brief_location,
          data.brief_finance,
          data.brief_timeframe,
          data.brief_property_type,
          data.profile_notes,
          data.facebook_page_id || null,
          data.facebook_page_access_token || null,
          store.nowIso(),
        ]
      );
      setFlash(res, "Client saved.");
      res.redirect(`/clients/${row.id}`);
    } catch (err) {
      const message = String(err.message || "");
      setFlash(
        res,
        /facebook_page_id/i.test(message) ? "That Facebook Page ID is already saved on another client." : "That client / company name is already in use.",
        "warn"
      );
      res.redirect("/clients/new");
    }
  })
);

app.get(
  "/clients/:id",
  route(async (req, res) => {
    const client = await store.clientById(Number(req.params.id));
    if (!client) return res.status(404).send("Client not found");
    const flash = takeFlash(req);
    clearFlash(res);
    const cycle = store.currentCycle(client.billing_start_date);
    const leads = await store.query(
      `SELECT leads.*, clients.company_name AS client_name
       FROM leads LEFT JOIN clients ON clients.id = leads.client_id
       WHERE leads.client_id = $1 ORDER BY leads.date_sent DESC, leads.id DESC`,
      [client.id]
    );
    const calls = await store.query(
      `SELECT calls.*, leads.buyer_name, leads.appointment_id
       FROM calls JOIN leads ON leads.id = calls.lead_id
       WHERE leads.client_id = $1 ORDER BY calls.id DESC LIMIT 12`,
      [client.id]
    );
    res.send(
      layout({
        title: client.company_name,
        nav: "/clients",
        flash,
        body: `
        <div class="page-head">
          <div>
            <p class="eyebrow">Client profile</p>
            <h1>${esc(client.company_name)}</h1>
            <p class="lede">${esc(client.contact_name || "No contact name")} · ${esc(clientRecipients(client).join(", ") || "No email")} · ${esc(client.status)}</p>
            <p class="help">Edit any client detail below, then save.</p>
          </div>
          <div class="row-actions">
            <form method="post" action="/clients/${client.id}/cycle-report">
              <button class="btn btn-primary" type="submit">Generate cycle PDF and email</button>
            </form>
            ${deleteButton(`/clients/${client.id}/delete`, `Delete client ${client.company_name}? Assigned leads will be kept and marked unassigned.`)}
          </div>
        </div>
        <div class="stats">
          <div class="stat"><strong>${esc(client.package || "—")}</strong><span>Package</span></div>
          <div class="stat"><strong>${esc(client.monthly_target ?? "—")}</strong><span>Monthly target</span></div>
          <div class="stat"><strong>${leads.filter((l) => l.qualification_status === "Qualified & Sent").length}</strong><span>Qualified and sent</span></div>
          <div class="stat"><strong>${cycle ? esc(displayDate(cycle.end)) : "—"}</strong><span>Current cycle ends</span></div>
        </div>
        <div class="grid-2">
          <form class="panel form" method="post" action="/clients/${client.id}">
            ${clientForm(client)}
            <div class="form-actions"><button class="btn btn-primary" type="submit">Save client changes</button></div>
          </form>
          <div class="stack">
            <section class="panel">
              <h2>Assigned leads</h2>
              ${leadTable(leads)}
            </section>
            <section class="panel">
              <h2>Recent calls</h2>
              ${
                calls.length
                  ? `<div class="call-list">${calls
                      .map(
                        (call) => `<article class="call"><time>${esc(call.called_at)} · ${esc(call.buyer_name)}</time><p>${esc(call.notes)}</p></article>`
                      )
                      .join("")}</div>`
                  : `<p class="muted">No calls recorded for this client's leads yet.</p>`
              }
            </section>
          </div>
        </div>
      `,
      })
    );
  })
);

app.post(
  "/clients/:id",
  route(async (req, res) => {
    const id = Number(req.params.id);
    const client = await store.clientById(id);
    if (!client) return res.status(404).send("Client not found");
    const data = readClientBody(req.body);
    if (data.facebook_page_id && !/^\d+$/.test(data.facebook_page_id)) {
      setFlash(res, "Facebook Page ID should contain numbers only.", "warn");
      return res.redirect(`/clients/${id}`);
    }
    try {
      await store.query(
        `UPDATE clients SET
          company_name = $1, client_type = $2, package = $3, monthly_target = $4, contact_name = $5, email = $6, report_emails = $7, phone = $8,
          status = $9, billing_start_date = $10, brief_budget = $11, brief_location = $12, brief_finance = $13,
          brief_timeframe = $14, brief_property_type = $15, profile_notes = $16, facebook_page_id = $17,
          facebook_page_access_token = $18
         WHERE id = $19`,
        [
          data.company_name,
          data.client_type,
          data.package,
          data.monthly_target,
          data.contact_name,
          data.email,
          data.report_emails,
          data.phone,
          data.status,
          data.billing_start_date,
          data.brief_budget,
          data.brief_location,
          data.brief_finance,
          data.brief_timeframe,
          data.brief_property_type,
          data.profile_notes,
          data.facebook_page_id || null,
          data.facebook_page_access_token || client.facebook_page_access_token || null,
          id,
        ]
      );
      setFlash(res, "Client profile saved.");
    } catch (err) {
      const message = String(err.message || "");
      setFlash(
        res,
        /facebook_page_id/i.test(message) ? "That Facebook Page ID is already saved on another client." : "That client / company name is already in use.",
        "warn"
      );
    }
    res.redirect(`/clients/${id}`);
  })
);

app.post(
  "/clients/:id/delete",
  route(async (req, res) => {
    const id = Number(req.params.id);
    const client = await store.clientById(id);
    if (!client) return res.status(404).send("Client not found");
    await store.query("UPDATE leads SET client_id = NULL, updated_at = $1 WHERE client_id = $2", [store.nowIso(), id]);
    await store.query("DELETE FROM reports WHERE client_id = $1", [id]);
    await store.query("DELETE FROM clients WHERE id = $1", [id]);
    setFlash(res, `Client ${client.company_name} deleted.`);
    res.redirect("/clients");
  })
);

app.post(
  "/clients/:id/cycle-report",
  route(async (req, res) => {
    const client = await store.clientById(Number(req.params.id));
    if (!client) return res.status(404).send("Client not found");
    const cycle = store.currentCycle(client.billing_start_date) || {
      start: client.billing_start_date || store.todaySydney(),
      end: store.todaySydney(),
    };
    try {
      const result = await createCycleReport(client.id, cycle);
      setFlash(
        res,
        `Cycle report ready with ${result.count} qualified appointment${result.count === 1 ? "" : "s"}. ${mailNote(result.mail, result.recipients)}`,
        result.mail.status === "sent" ? "ok" : "warn"
      );
      res.redirect(`/reports`);
    } catch (err) {
      setFlash(res, err.message, "warn");
      res.redirect(`/clients/${client.id}`);
    }
  })
);

app.get(
  "/reports",
  route(async (req, res) => {
    const flash = takeFlash(req);
    clearFlash(res);
    const rows = await store.query(
      `SELECT reports.id, reports.kind, reports.cycle_start, reports.cycle_end, reports.email_status, reports.email_detail,
              clients.company_name, leads.buyer_name, leads.appointment_id
       FROM reports
       LEFT JOIN clients ON clients.id = reports.client_id
       LEFT JOIN leads ON leads.id = reports.lead_id
       ORDER BY reports.id DESC`
    );
    const mail = mailConfig();
    res.send(
      layout({
        title: "Reports",
        nav: "/reports",
        flash,
        body: `
        <div class="page-head">
          <div>
            <p class="eyebrow">PDF reports</p>
            <h1>Reports</h1>
            <p class="lede">${mail.ready ? "Mail is configured. New reports will be emailed." : "Mail is not configured yet. PDFs are stored here and can be sent once Resend is connected in Vercel."}</p>
          </div>
        </div>
        <section class="panel">
          ${
            rows.length
              ? `<table><thead><tr><th>Report</th><th>Client</th><th>Email</th><th>PDF</th><th></th></tr></thead><tbody>
                ${rows
                  .map(
                    (row) => `<tr>
                      <td>${row.kind === "cycle" ? "Billing cycle" : "Lead handover"}<div class="muted">${esc(row.appointment_id || `${displayDate(row.cycle_start)} to ${displayDate(row.cycle_end)}`)}</div></td>
                      <td>${esc(row.company_name || "—")}<div class="muted">${esc(row.buyer_name || "")}</div></td>
                      <td>${esc(row.email_status)}<div class="muted">${esc(row.email_detail || "")}</div></td>
                      <td><a href="/reports/${row.id}/pdf">Open PDF</a></td>
                      <td>${
                        row.email_status === "sent"
                          ? ""
                          : `<form method="post" action="/reports/${row.id}/send"><button class="btn btn-ghost btn-small" type="submit">Send email</button></form>`
                      }</td>
                    </tr>`
                  )
                  .join("")}
              </tbody></table>`
              : `<p class="muted">No reports yet. Assign a lead or generate a client cycle report.</p>`
          }
        </section>
      `,
      })
    );
  })
);

app.post(
  "/reports/:id/send",
  route(async (req, res) => {
    const id = Number(req.params.id);
    const row = await store.one(
      `SELECT reports.*, clients.company_name, clients.email AS client_email, clients.report_emails,
              leads.appointment_id, leads.buyer_name
       FROM reports
       LEFT JOIN clients ON clients.id = reports.client_id
       LEFT JOIN leads ON leads.id = reports.lead_id
       WHERE reports.id = $1`,
      [id]
    );
    if (!row || !row.pdf_bytes) {
      setFlash(res, "Report not found.", "warn");
      return res.redirect("/reports");
    }
    const pdf = Buffer.isBuffer(row.pdf_bytes) ? row.pdf_bytes : Buffer.from(row.pdf_bytes);
    const recipients = clientRecipients({ email: row.client_email, report_emails: row.report_emails });
    const to = recipients.join(", ") || row.email_to || "";
    const cycleStart = isoDate(row.cycle_start);
    const cycleEnd = isoDate(row.cycle_end);
    const subject =
      row.kind === "cycle"
        ? `AppointmentHQ cycle report ${cycleStart} to ${cycleEnd}`
        : `AppointmentHQ qualified appointment ${row.appointment_id || ""}`.trim();
    const text =
      row.kind === "cycle"
        ? `Attached is the AppointmentHQ report of qualified appointments sent to ${row.company_name || "the client"} from ${cycleStart} to ${cycleEnd}.`
        : `A qualified buyer appointment has been assigned to ${row.company_name || "the client"}. The PDF report is attached.`;
    const mail = await sendReportEmail({
      to: recipients.length ? recipients : to,
      subject,
      text,
      pdf,
      filename: row.filename || "report.pdf",
    });
    await store.query("UPDATE reports SET email_to = $1, email_status = $2, email_detail = $3 WHERE id = $4", [
      to,
      mail.status,
      mail.detail,
      id,
    ]);
    setFlash(
      res,
      mail.status === "sent" ? `Report emailed to ${to}.` : mail.detail,
      mail.status === "sent" ? "ok" : "warn"
    );
    res.redirect("/reports");
  })
);

app.get(
  "/reports/:id/pdf",
  route(async (req, res) => {
    const row = await store.one("SELECT filename, pdf_bytes FROM reports WHERE id = $1", [Number(req.params.id)]);
    if (!row || !row.pdf_bytes) return res.status(404).send("PDF not found");
    const pdf = Buffer.isBuffer(row.pdf_bytes) ? row.pdf_bytes : Buffer.from(row.pdf_bytes);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${path.basename(row.filename || "report.pdf")}"`);
    res.send(pdf);
  })
);

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  console.error(err);
  res.status(500).send("The CRM could not complete that request.");
});

module.exports = app;

if (!process.env.VERCEL) {
  app.listen(PORT, "127.0.0.1", () => {
    console.log(`AppointmentHQ CRM running at http://127.0.0.1:${PORT}`);
    store
      .init()
      .then(() => sendDueCycleReports())
      .catch((err) => console.error("Startup failed", err.message));
    setInterval(() => {
      sendDueCycleReports().catch((err) => console.error("Cycle report check failed", err.message));
    }, 60 * 60 * 1000);
  });
}
