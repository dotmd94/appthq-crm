ALTER TABLE clients ADD COLUMN IF NOT EXISTS facebook_page_id TEXT;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS facebook_page_access_token TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS clients_facebook_page_id_uidx
  ON clients (facebook_page_id)
  WHERE facebook_page_id IS NOT NULL AND facebook_page_id <> '';
