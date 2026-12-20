const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const pg = require("pg");

const ROOT = path.join(__dirname, "..");
const DATA_DIR = path.join(ROOT, "data");
const MIGRATIONS_DIR = path.join(ROOT, "migrations");
const LOCAL_DB_DIR = path.join(ROOT, ".pglite");

let pool;
let localPromise;
let readyPromise;

function databaseUrl() {
  return (process.env.DATABASE_URL || "").trim();
}

function onVercel() {
  return Boolean((process.env.VERCEL || "").trim());
}

function poolConfig(url) {
  const local = /localhost|127\.0\.0\.1/.test(url);
  return {
    connectionString: url,
    max: 5,
    ssl: local ? false : { rejectUnauthorized: false },
  };
}

async function query(text, params = []) {
  await ready();
  if (databaseUrl()) {
    pool ??= new pg.Pool(poolConfig(databaseUrl()));
    const result = await pool.query(text, params);
    return result.rows;
  }
  const db = await localPromise;
  const result = await db.query(text, params);
  return result.rows;
}

async function one(text, params = []) {
  const rows = await query(text, params);
  return rows[0] || null;
}

async function ready() {
  readyPromise ??= start().catch((error) => {
    readyPromise = undefined;
    throw error;
  });
  return readyPromise;
}

async function start() {
  if (databaseUrl()) {
    pool ??= new pg.Pool(poolConfig(databaseUrl()));
    await applyMigrations({
      exec: (sql) => pool.query(sql),
      query: async (sql, params) => (await pool.query(sql, params)).rows,
    });
    return;
  }
  if (onVercel()) {
    throw new Error("DATABASE_URL is not set. Connect a Postgres database in Vercel and redeploy.");
  }
  localPromise ??= startLocal();
  await localPromise;
}

async function startLocal() {
  const { PGlite } = require("@electric-sql/pglite");
  const db = new PGlite(LOCAL_DB_DIR);
  await applyMigrations({
    exec: (sql) => db.exec(sql),
    query: async (sql, params) => (await db.query(sql, params)).rows,
  });
  return db;
}

async function applyMigrations(client) {
  await client.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  const done = new Set((await client.query("SELECT name FROM schema_migrations")).map((row) => row.name));
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort();
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    await client.exec(sql);
    await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
  }
}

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

async function getSetting(key) {
  const row = await one("SELECT value FROM settings WHERE key = $1", [key]);
  return row ? row.value : null;
}

async function setSetting(key, value) {
  await query(
    `INSERT INTO settings (key, value) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [key, value]
  );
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

async function ensureAuth() {
  const envPassword = process.env.CRM_PASSWORD && process.env.CRM_PASSWORD.trim();
  if (envPassword) {
    await setSetting("password_hash", hashPassword(envPassword));
    return { source: "env" };
  }
  if (await getSetting("password_hash")) return { source: "stored" };
  if (onVercel() || process.env.NODE_ENV === "production") {
    throw new Error("CRM_PASSWORD is not set.");
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const password = crypto.randomBytes(9).toString("base64url");
  await setSetting("password_hash", hashPassword(password));
  const loginPath = path.join(DATA_DIR, "local-login.txt");
  fs.writeFileSync(loginPath, `AppointmentHQ CRM shared login\nPassword: ${password}\n`, { mode: 0o600 });
  console.log(`Shared login password written to ${loginPath}`);
  return { source: "generated", loginPath };
}

async function ensureSessionSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim()) {
    return process.env.SESSION_SECRET.trim();
  }
  if (onVercel() || process.env.NODE_ENV === "production") {
    throw new Error("SESSION_SECRET is not set.");
  }
  let secret = await getSetting("session_secret");
  if (!secret) {
    secret = crypto.randomBytes(32).toString("hex");
    await setSetting("session_secret", secret);
  }
  return secret;
}

async function nextAppointmentId() {
  const year = todaySydney().slice(0, 4);
  const prefix = `AHQ-${year}-`;
  const row = await one(
    "SELECT appointment_id FROM leads WHERE appointment_id LIKE $1 ORDER BY appointment_id DESC LIMIT 1",
    [`${prefix}%`]
  );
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

async function importLocalSqlite() {
  if (databaseUrl()) return;
  const sqlitePath = path.join(DATA_DIR, "crm.sqlite");
  if (!fs.existsSync(sqlitePath)) return;
  const existing = await one("SELECT COUNT(*)::int AS n FROM clients");
  if (existing && existing.n > 0) return;

  const { DatabaseSync } = require("node:sqlite");
  const sqlite = new DatabaseSync(sqlitePath, { readOnly: true });
  try {
    const clients = sqlite.prepare("SELECT * FROM clients").all();
    for (const client of clients) {
      await query(
        `INSERT INTO clients (
          id, company_name, client_type, package, monthly_target, contact_name, email, phone, status,
          billing_start_date, brief_budget, brief_location, brief_finance, brief_timeframe,
          brief_property_type, profile_notes, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
        ON CONFLICT (id) DO NOTHING`,
        [
          client.id,
          client.company_name,
          client.client_type,
          client.package,
          client.monthly_target,
          client.contact_name,
          client.email,
          client.phone,
          client.status,
          client.billing_start_date,
          client.brief_budget,
          client.brief_location,
          client.brief_finance,
          client.brief_timeframe,
          client.brief_property_type,
          client.profile_notes,
          client.created_at,
        ]
      );
    }
    const leads = sqlite.prepare("SELECT * FROM leads").all();
    for (const lead of leads) {
      await query(
        `INSERT INTO leads (
          id, appointment_id, buyer_name, client_id, date_received, date_sent, email, phone,
          preferred_location, buyer_budget, property_type, finance_position, buying_timeframe,
          qualification_status, meets_client_brief, call_notes, lead_source, client_feedback,
          follow_up, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
        ON CONFLICT (id) DO NOTHING`,
        [
          lead.id,
          lead.appointment_id,
          lead.buyer_name,
          lead.client_id,
          lead.date_received,
          lead.date_sent,
          lead.email,
          lead.phone,
          lead.preferred_location,
          lead.buyer_budget,
          lead.property_type,
          lead.finance_position,
          lead.buying_timeframe,
          lead.qualification_status,
          lead.meets_client_brief,
          lead.call_notes,
          lead.lead_source,
          lead.client_feedback,
          lead.follow_up,
          lead.created_at,
          lead.updated_at,
        ]
      );
    }
    const calls = sqlite.prepare("SELECT * FROM calls").all();
    for (const call of calls) {
      await query(
        `INSERT INTO calls (id, lead_id, called_at, notes, outcome, created_at)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING`,
        [call.id, call.lead_id, call.called_at, call.notes, call.outcome, call.created_at]
      );
    }
    await query(`SELECT setval(pg_get_serial_sequence('clients', 'id'), COALESCE((SELECT MAX(id) FROM clients), 1))`);
    await query(`SELECT setval(pg_get_serial_sequence('leads', 'id'), COALESCE((SELECT MAX(id) FROM leads), 1))`);
    await query(`SELECT setval(pg_get_serial_sequence('calls', 'id'), COALESCE((SELECT MAX(id) FROM calls), 1))`);
  } finally {
    sqlite.close();
  }
}

async function seedIfEmpty() {
  const count = await one("SELECT COUNT(*)::int AS n FROM clients");
  if (count && count.n > 0) return;

  const created = nowIso();
  await query(
    `INSERT INTO clients (
      company_name, client_type, package, monthly_target, contact_name, email, phone, status,
      billing_start_date, brief_budget, brief_location, brief_finance, brief_timeframe,
      brief_property_type, profile_notes, created_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [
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
      created,
    ]
  );

  const insertLead = `INSERT INTO leads (
      appointment_id, buyer_name, client_id, date_received, date_sent, email, phone,
      preferred_location, buyer_budget, property_type, finance_position, buying_timeframe,
      qualification_status, meets_client_brief, call_notes, lead_source, client_feedback,
      follow_up, created_at, updated_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`;

  await query(insertLead, [
    await nextAppointmentId(),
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
    created,
  ]);

  await query(insertLead, [
    await nextAppointmentId(),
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
    created,
  ]);
}

async function clientById(id) {
  return one("SELECT * FROM clients WHERE id = $1", [id]);
}

async function leadById(id) {
  return one(
    `SELECT leads.*, clients.company_name AS client_name, clients.email AS client_email,
            clients.contact_name AS client_contact
     FROM leads
     LEFT JOIN clients ON clients.id = leads.client_id
     WHERE leads.id = $1`,
    [id]
  );
}

async function leadsForClientCycle(clientId, start, end) {
  return query(
    `SELECT leads.*, clients.company_name AS client_name
     FROM leads
     LEFT JOIN clients ON clients.id = leads.client_id
     WHERE leads.client_id = $1
       AND leads.qualification_status = 'Qualified & Sent'
       AND leads.date_sent IS NOT NULL
       AND leads.date_sent >= $2
       AND leads.date_sent <= $3
     ORDER BY leads.date_sent, leads.appointment_id`,
    [clientId, start, end]
  );
}

async function init() {
  await ready();
  await importLocalSqlite();
  await ensureAuth();
  await ensureSessionSecret();
  await seedIfEmpty();
}

module.exports = {
  query,
  one,
  DATA_DIR,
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
  init,
  onVercel,
};
