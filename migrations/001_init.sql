CREATE TABLE IF NOT EXISTS clients (
  id SERIAL PRIMARY KEY,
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
  id SERIAL PRIMARY KEY,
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
  id SERIAL PRIMARY KEY,
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  called_at TEXT NOT NULL,
  notes TEXT NOT NULL,
  outcome TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reports (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL,
  client_id INTEGER REFERENCES clients(id),
  lead_id INTEGER REFERENCES leads(id),
  cycle_start TEXT,
  cycle_end TEXT,
  pdf_bytes BYTEA NOT NULL,
  filename TEXT NOT NULL,
  email_to TEXT,
  email_status TEXT NOT NULL,
  email_detail TEXT,
  created_at TEXT NOT NULL
);

INSERT INTO clients (
  company_name, client_type, package, monthly_target, contact_name, email, phone, status,
  billing_start_date, brief_budget, brief_location, brief_finance, brief_timeframe,
  brief_property_type, profile_notes, created_at
)
SELECT
  'Harbour & Co Realty',
  'Real estate agent',
  '10',
  10,
  'Alex Chen',
  'alex@harbourco.example',
  '02 9000 1100',
  'Active',
  '2026-12-01',
  '$900,000 to $1.2m',
  'Inner west Sydney',
  'Pre-approved',
  'Within 3 months',
  'House or townhouse',
  'Wants owner-occupiers only. No investors. Prefers buyers who can inspect on weekdays.',
  '2026-12-19T00:00:00.000Z'
WHERE NOT EXISTS (SELECT 1 FROM clients);

INSERT INTO leads (
  appointment_id, buyer_name, client_id, date_received, date_sent, email, phone,
  preferred_location, buyer_budget, property_type, finance_position, buying_timeframe,
  qualification_status, meets_client_brief, call_notes, lead_source, client_feedback,
  follow_up, created_at, updated_at
)
SELECT
  'AHQ-2026-0001',
  'Priya Shah',
  NULL,
  '2026-12-18',
  NULL,
  'priya.shah@example.com',
  '0412 000 111',
  'Marrickville',
  '$1.05m',
  'Townhouse',
  'Pre-approved',
  '2 months',
  'Pre-Qualifying',
  'Pending',
  'Called once. Confirmed budget and finance. Second call booked to confirm inspection availability.',
  'Paid Ads',
  'Not updated',
  'Call back to lock inspection window.',
  '2026-12-19T00:00:00.000Z',
  '2026-12-19T00:00:00.000Z'
WHERE NOT EXISTS (SELECT 1 FROM leads WHERE appointment_id = 'AHQ-2026-0001');

INSERT INTO leads (
  appointment_id, buyer_name, client_id, date_received, date_sent, email, phone,
  preferred_location, buyer_budget, property_type, finance_position, buying_timeframe,
  qualification_status, meets_client_brief, call_notes, lead_source, client_feedback,
  follow_up, created_at, updated_at
)
SELECT
  'AHQ-2026-0002',
  'Jordan Miles',
  NULL,
  '2026-12-17',
  NULL,
  'jordan.miles@example.com',
  '0412 000 222',
  'Parramatta',
  '$700,000',
  'Apartment',
  'Still saving deposit',
  '12 months',
  'New Enquiry',
  'Pending',
  'Form fill only. Not yet spoken to.',
  'Website',
  'Not updated',
  '',
  '2026-12-19T00:00:00.000Z',
  '2026-12-19T00:00:00.000Z'
WHERE NOT EXISTS (SELECT 1 FROM leads WHERE appointment_id = 'AHQ-2026-0002');
