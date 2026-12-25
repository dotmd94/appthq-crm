# AppointmentHQ CRM

Internal web app for AppointmentHQ staff. Add buyer leads, mark whether each lead is appointment-worthy, assign qualified leads to clients, record calls, and generate PDF reports.

## Run locally

```bash
cd "/Users/deandion/Desktop/appthq CRM"
npm install
npm start
```

Open [http://127.0.0.1:3847](http://127.0.0.1:3847).

On first start, if `CRM_PASSWORD` is not set, the shared password is written to `data/local-login.txt`. That file stays on this machine and is not committed. Local records are stored in `.pglite/`.

## Vercel

The live app needs these environment variables:

- `DATABASE_URL` from the Postgres database connected to the Vercel project
- `CRM_PASSWORD`
- `SESSION_SECRET`
- `CRON_SECRET`

Email sends only when Resend is connected as described below.

## Meta Lead Ads

New Instant Form leads can be imported automatically. In the Meta app, set the Page webhook callback URL to `https://appthq-crm.vercel.app/api/meta/leads`, subscribe each client Page to `leadgen`, and add these Vercel environment variables:

- `META_VERIFY_TOKEN` the same verify token entered in the Meta app
- `META_APP_SECRET` from the Meta app
- `META_PAGE_ACCESS_TOKEN` optional fallback Page token with `leads_retrieval`

Each client record should store that client's Facebook Page ID and Page access token. Incoming leads are assigned to the client whose Page ID matches. Imported leads are saved as Paid Ads, New Enquiry, and appointment-worthy Pending. Staff still qualify the buyer before the report is sent. Duplicate Meta deliveries are ignored.

## Email

PDF reports are always generated. Google App Passwords are not required. Email sends when these are set:

- `RESEND_API_KEY` from the Resend account
- `MAIL_FROM` an address on the verified domain, for example `AppointmentHQ <reports@appthq.com.au>`

`appthq.com.au` DNS is hosted at nameserver.net.au. Add the domain in Resend, copy the DNS records Resend shows, and add those records at the DNS host. Inbox mail can stay on Google Workspace.

SMTP remains available as a fallback when `SMTP_HOST`, `SMTP_FROM`, `SMTP_USER` and `SMTP_PASS` are set.

Each client can have several report emails, one per line. Assigning a worthy lead emails those addresses. The add-lead page and the lead page also have a button to send that lead’s report.

Until mail is connected, each report is stored and marked as waiting for mail credentials. After the settings are added, open Reports and use Send email for any report that has not been sent.

## Data

On Vercel, records and PDF reports live in Postgres. Locally, they live in `.pglite/`.
