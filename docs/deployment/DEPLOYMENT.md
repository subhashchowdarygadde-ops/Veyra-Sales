# Deployment (AWS Mumbai, ap-south-1)

Status: **target design, not yet provisioned.** Nothing has been deployed. Readiness: [RELEASE_READINESS.md](RELEASE_READINESS.md). Step by step: [PRODUCTION_CHECKLIST.md](PRODUCTION_CHECKLIST.md).

## Target topology

| Component | AWS service | Notes |
|---|---|---|
| API, worker | ECS on Fargate (2+ tasks across AZs) behind an Application Load Balancer | Container images in ECR, built by CI |
| Web | ECS Fargate (Next.js server) or Amplify Hosting | Same ALB/CloudFront |
| Database | Amazon RDS for PostgreSQL 16, Multi-AZ | Automated backups (PITR, 35-day retention), encryption at rest (KMS) |
| Files (PDFs, attachments) | S3 (private, SSE-KMS), signed URLs | Phase 3+ |
| Email | Amazon SES (ap-south-1) through its SMTP interface | Implemented as SMTP delivery; set `EMAIL_TRANSPORT=smtp` and `SMTP_URL` |
| Secrets | AWS Secrets Manager → task env vars | `SESSION_SECRET`, DB credentials |
| TLS / edge | ACM certificates, CloudFront + AWS WAF | Rate limiting also in app |
| Logs / metrics | CloudWatch Logs + metrics, alarms | Error tracking provider TBD |

Data residency: all customer data stays in ap-south-1 (backups included).

## Environments

`development` (local), `staging` (AWS, separate account or VPC, anonymised data), `production`. Separate databases, secrets and payment-gateway keys per environment; test gateway keys are never used in production.

## Release procedure (planned)

1. CI green on `main` (lint, typecheck, tests, audit).
2. Build and push images tagged with the commit SHA.
3. Run `pnpm db:migrate` as a one-off ECS task with the owner credentials. Migrations must be backward compatible with the running version (expand → migrate → contract).
4. Rolling deploy of API/web/worker; ALB health checks on `/health/ready`.
5. Rollback: redeploy previous image; database changes are rolled forward with a corrective migration (down migrations are for development only).

## Container images (Phase 7c)

`infra/docker/api.Dockerfile` builds two targets: `api` (the HTTP API; with `JOBS_ENABLED=true` the same image is the background worker) and `migrate` (a one-off task that runs the migrations). `infra/docker/web.Dockerfile` builds the web app; `API_ORIGIN`, where it proxies `/api/v1`, is a build argument because Next.js fixes rewrites at build time. Images run as the unprivileged `node` user and have health checks (`/health/live`, `/login`). CI builds all three and runs them together on every push.

## Backups and recovery

RDS automated backups + PITR, a dedicated BYPASSRLS backup role and a restore drill that checks the copy: [docs/operations/BACKUP_AND_RESTORE.md](../operations/BACKUP_AND_RESTORE.md). Targets RPO 5 minutes, RTO 1 hour, to be measured on staging.

## Email and background jobs (Phase 4)

| Variable | Meaning |
|---|---|
| `EMAIL_TRANSPORT` | `none` (emails stay queued and show as queued in the app) or `smtp` |
| `SMTP_URL` | Required with `smtp`. Amazon SES Mumbai: `smtps://<SMTP user>:<SMTP password>@email-smtp.ap-south-1.amazonaws.com:465` (SES SMTP credentials, kept in Secrets Manager) |
| `EMAIL_FROM` | A verified SES identity, for example `billing@yourdomain.in` |
| `JOBS_ENABLED` | `true` on exactly one worker task: sends queued email every 30 seconds and runs payment reminders daily |
| `REMINDER_HOUR_UTC` | Hour (UTC) of the daily reminder run; default 3 (08:30 IST) |

The customer portal (Phase 5d) depends on this: customers sign in only through emailed links, so with `EMAIL_TRANSPORT=none` nobody can sign in to the portal. Links point at `WEB_PUBLIC_URL`, which must be the public HTTPS address of the web app. Portal cookies are `Secure` in production.

The same worker runs the automation rules every 5 minutes (ADR-0012): new outbox events and scheduled checks become in-app notifications, and email copies for rules where an owner turned them on. Email copies need `EMAIL_TRANSPORT=smtp`; in-app notifications do not.

The email worker claims messages with `SKIP LOCKED`, so a second worker would not double-send, but reminders should still run on one task. Failed sends retry after 1, 5, 30, 120 and 360 minutes. SES bounce and complaint notifications are not processed yet.

## Online payments (Phase 5a)

- Set `GATEWAY_SECRETS_KEY` (32 random bytes, base64) from AWS Secrets Manager in ap-south-1. Without it the settings page explains that online payments are off and no keys can be stored. Back it up with the database backups' key material: losing it means every organization must re-enter its gateway keys.
- The API must be reachable from the gateway at `API_PUBLIC_URL` (webhook endpoint `/api/v1/webhooks/{provider}/{token}`) over HTTPS. Outbound HTTPS to `api.stripe.com` and `api.razorpay.com` must be allowed.
- `JOBS_ENABLED=true` on one or more instances runs webhook retries and checkout read-backs every `GATEWAY_JOB_INTERVAL_SECONDS` (default 120). Safe on several instances: processing takes a row lock on each checkout.
- Before go-live, run the Stripe test-mode checklist in docs/testing/TESTING.md with real test keys.

## Security settings (Phase 7b)

- Production refuses to start unless `WEB_PUBLIC_URL` and `API_PUBLIC_URL` use https and `SESSION_SECRET` has at least 48 characters (generate it, do not type it).
- `SESSION_IDLE_MINUTES` (60), `LOGIN_LOCKOUT_THRESHOLD` (10), `LOGIN_LOCKOUT_MINUTES` (15) and `PASSWORD_RESET_TTL_MINUTES` (30) can be tuned; the defaults follow the security review.
- Password reset and lockout emails need email delivery (`EMAIL_TRANSPORT=smtp`); without it they stay queued and users cannot recover their passwords.
- The web app sends HSTS (two years, subdomains included) in production builds: serve every subdomain over HTTPS before enabling it on a real domain.
