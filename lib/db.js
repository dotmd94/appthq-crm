const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { DatabaseSync } = require("node:sqlite");

const ROOT = path.join(__dirname, "..");
const DATA_DIR = path.join(ROOT, "data");
const REPORT_DIR = path.join(DATA_DIR, "reports");
const DB_PATH = path.join(DATA_DIR, "crm.sqlite");

fs.mkdirSync(REPORT_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA foreign_keys = ON");
db.exec("PRAGMA journal_mode = WAL");

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_name TEXT NOT NULL UNIQUE,
  client_type TEXT,
  package TEXT,
  monthly_target INTEGER,
  contact_name TEXT,
  email TEXT,
  phone TEXT,
  status TEXT NOT NULL DEFAULT 'Active',
  billing_start_date TEXT,
  brief_budget TEXT,
  brief_location TEXT,
  brief_finance TEXT,
  brief_timeframe TEXT,
  brief_property_type TEXT,
  profile_notes TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  appointment_id TEXT UNIQUE,
  buyer_name TEXT NOT NULL,
  client_id INTEGER REFERENCES clients(id),
  date_received TEXT,
  date_sent TEXT,
  email TEXT,
  phone TEXT,
  preferred_location TEXT,
  buyer_budget TEXT,
  property_type TEXT,
  finance_position TEXT,
  buying_timeframe TEXT,
  qualification_status TEXT NOT NULL DEFAULT 'New Enquiry',
  meets_client_brief TEXT NOT NULL DEFAULT 'Pending',
  call_notes TEXT,
  lead_source TEXT,
  client_feedback TEXT NOT NULL DEFAULT 'Not updated',
  follow_up TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  called_at TEXT NOT NULL,
  notes TEXT NOT NULL,
  outcome TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  client_id INTEGER REFERENCES clients(id),
  lead_id INTEGER REFERENCES leads(id),
  cycle_start TEXT,
  cycle_end TEXT,
  pdf_path TEXT NOT NULL,
  email_to TEXT,
  email_status TEXT NOT NULL,
  email_detail TEXT,
  created_at TEXT NOT NULL
);
`);

function nowIso() {
  return new Date().toISOString();
}

function todaySydney() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Sydney",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function getSetting(key) {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  return row ? row.value : null;
}

function setSetting(key, value) {
  db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(key, value);
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(password, salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !password) return false;
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const check = crypto.scryptSync(password, salt, 32);
  const expected = Buffer.from(hash, "hex");
  if (check.length !== expected.length) return false;
  return crypto.timingSafeEqual(check, expected);
}

function ensureAuth() {
  const envPassword = process.env.CRM_PASSWORD && process.env.CRM_PASSWORD.trim();
  if (envPassword) {
    setSetting("password_hash", hashPassword(envPassword));
    return { source: "env" };
  }
  if (getSetting("password_hash")) return { source: "stored" };

  const password = crypto.randomBytes(9).toString("base64url");
  setSetting("password_hash", hashPassword(password));
  const loginPath = path.join(DATA_DIR, "local-login.txt");
  fs.writeFileSync(
    loginPath,
    `AppointmentHQ CRM shared login\nPassword: ${password}\n`,
    { mode: 0o600 }
  );
  console.log(`Shared login password written to ${loginPath}`);
  return { source: "generated", loginPath };
}

function ensureSessionSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim()) {
    return process.env.SESSION_SECRET.trim();
  }
  let secret = getSetting("session_secret");
  if (!secret) {
    secret = crypto.randomBytes(32).toString("hex");
    setSetting("session_secret", secret);
  }
  return secret;
}

function nextAppointmentId() {
  const year = todaySydney().slice(0, 4);
  const prefix = `AHQ-${year}-`;
  const row = db
    .prepare(
      "SELECT appointment_id FROM leads WHERE appointment_id LIKE ? ORDER BY appointment_id DESC LIMIT 1"
    )
    .get(`${prefix}%`);
  let n = 1;
  if (row && row.appointment_id) {
    const part = Number(row.appointment_id.slice(prefix.length));
    if (Number.isFinite(part)) n = part + 1;
  }
  return `${prefix}${String(n).padStart(4, "0")}`;
}

function reportingMonth(dateSent) {
  if (!dateSent) return "";
  return `${dateSent.slice(0, 7)}-01`;
}

function addMonths(isoDate, months) {
  const [y, m, d] = isoDate.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1 + months, d));
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function addDays(isoDate, days) {
  const [y, m, d] = isoDate.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return date.toISOString().slice(0, 10);
}

function currentCycle(billingStart, today = todaySydney()) {
  if (!billingStart) return null;
  let start = billingStart;
  if (today < start) {
    return { start, end: addDays(addMonths(start, 1), -1), open: false };
  }
  while (addMonths(start, 1) <= today) {
    start = addMonths(start, 1);
  }
  const next = addMonths(start, 1);
  return { start, end: addDays(next, -1), open: true };
}

function completedCycles(billingStart, today = todaySydney()) {
  const cycles = [];
  if (!billingStart) return cycles;
  let start = billingStart;
  while (addMonths(start, 1) <= today) {
    const end = addDays(addMonths(start, 1), -1);
    cycles.push({ start, end });
    start = addMonths(start, 1);
  }
  return cycles;
}

function seedIfEmpty() {
  const count = db.prepare("SELECT COUNT(*) AS n FROM clients").get().n;
  if (count > 0) return;

  const created = nowIso();
  db.prepare(
    `INSERT INTO clients (
      company_name, client_type, package, monthly_target, contact_name, email, phone, status,
      billing_start_date, brief_budget, brief_location, brief_finance, brief_timeframe,
      brief_property_type, profile_notes, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    "Harbour & Co Realty",
    "Real estate agent",
    "10",
    10,
    "Alex Chen",
    "alex@harbourco.example",
    "02 9000 1100",
    "Active",
    "2026-12-01",
    "$900,000 to $1.2m",
    "Inner west Sydney",
    "Pre-approved",
    "Within 3 months",
    "House or townhouse",
    "Wants owner-occupiers only. No investors. Prefers buyers who can inspect on weekdays.",
    created
  );

  const insertLead = db.prepare(
    `INSERT INTO leads (
      appointment_id, buyer_name, client_id, date_received, date_sent, email, phone,
      preferred_location, buyer_budget, property_type, finance_position, buying_timeframe,
      qualification_status, meets_client_brief, call_notes, lead_source, client_feedback,
      follow_up, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  insertLead.run(
    nextAppointmentId(),
    "Priya Shah",
    null,
    "2026-12-18",
    null,
    "priya.shah@example.com",
    "0412 000 111",
    "Marrickville",
    "$1.05m",
    "Townhouse",
    "Pre-approved",
    "2 months",
    "Pre-Qualifying",
    "Pending",
    "Called once. Confirmed budget and finance. Second call booked to confirm inspection availability.",
    "Paid Ads",
    "Not updated",
    "Call back to lock inspection window.",
    created,
    created
  );

  insertLead.run(
    nextAppointmentId(),
    "Jordan Miles",
    null,
    "2026-12-17",
    null,
    "jordan.miles@example.com",
    "0412 000 222",
    "Parramatta",
    "$700,000",
    "Apartment",
    "Still saving deposit",
    "12 months",
    "New Enquiry",
    "Pending",
    "Form fill only. Not yet spoken to.",
    "Website",
    "Not updated",
    "",
    created,
    created
  );
}

function clientById(id) {
  return db.prepare("SELECT * FROM clients WHERE id = ?").get(id);
}

function leadById(id) {
  return db
    .prepare(
      `SELECT leads.*, clients.company_name AS client_name, clients.email AS client_email,
              clients.contact_name AS client_contact
       FROM leads
       LEFT JOIN clients ON clients.id = leads.client_id
       WHERE leads.id = ?`
    )
    .get(id);
}

function leadsForClientCycle(clientId, start, end) {
  return db
    .prepare(
      `SELECT leads.*, clients.company_name AS client_name
       FROM leads
       LEFT JOIN clients ON clients.id = leads.client_id
       WHERE leads.client_id = ?
         AND leads.qualification_status = 'Qualified & Sent'
         AND leads.date_sent IS NOT NULL
         AND leads.date_sent >= ?
         AND leads.date_sent <= ?
       ORDER BY leads.date_sent, leads.appointment_id`
    )
    .all(clientId, start, end);
}

module.exports = {
  db,
  DATA_DIR,
  REPORT_DIR,
  nowIso,
  todaySydney,
  getSetting,
  setSetting,
  verifyPassword,
  ensureAuth,
  ensureSessionSecret,
  nextAppointmentId,
  reportingMonth,
  addMonths,
  addDays,
  currentCycle,
  completedCycles,
  seedIfEmpty,
  clientById,
  leadById,
  leadsForClientCycle,
};
