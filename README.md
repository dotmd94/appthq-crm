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

Email sends only when the Google mail settings below are also set.

## Email

`appthq.com.au` mail is hosted by Google Workspace. PDF reports are always generated. Email sends only when these are set:

- `SMTP_HOST=smtp.gmail.com`
- `SMTP_PORT=587`
- `SMTP_SECURE=false`
- `SMTP_USER` the Google Workspace mailbox that sends the reports
- `SMTP_PASS` a Google App Password for that mailbox, not the normal account password
- `SMTP_FROM` the same mailbox, for example `AppointmentHQ <name@appthq.com.au>`

Until then, each report is stored and marked as waiting for mail credentials. After the settings are added, open Reports and use Send email for any report that has not been sent.

## Data

On Vercel, records and PDF reports live in Postgres. Locally, they live in `.pglite/`.
