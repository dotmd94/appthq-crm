ALTER TABLE clients ADD COLUMN IF NOT EXISTS report_emails TEXT;

UPDATE clients
SET report_emails = email
WHERE (report_emails IS NULL OR report_emails = '')
  AND email IS NOT NULL
  AND email <> '';
