ALTER TABLE leads ADD COLUMN IF NOT EXISTS meta_lead_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS leads_meta_lead_id_uidx
  ON leads (meta_lead_id)
  WHERE meta_lead_id IS NOT NULL;
