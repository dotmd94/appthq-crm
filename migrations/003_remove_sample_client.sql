UPDATE leads
SET client_id = NULL
WHERE client_id IN (
  SELECT id FROM clients
  WHERE company_name = 'Harbour & Co Realty'
    AND contact_name = 'Alex Chen'
    AND email = 'alex@harbourco.example'
);

DELETE FROM reports
WHERE client_id IN (
  SELECT id FROM clients
  WHERE company_name = 'Harbour & Co Realty'
    AND contact_name = 'Alex Chen'
    AND email = 'alex@harbourco.example'
);

DELETE FROM clients
WHERE company_name = 'Harbour & Co Realty'
  AND contact_name = 'Alex Chen'
  AND email = 'alex@harbourco.example';
