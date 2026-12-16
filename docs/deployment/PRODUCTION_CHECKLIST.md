# Production deployment checklist

Work through this list on **staging first**, then production. Tick an item only when it has been
done and checked in that environment. Nothing here has been done on AWS yet
(docs/deployment/RELEASE_READINESS.md).

Region: AWS Mumbai (ap-south-1) for every resource, backups included.

## 1. Accounts and network

- [ ] Separate AWS accounts (or at least VPCs) for staging and production.
- [ ] VPC with private subnets in two availability zones for ECS tasks and RDS; public subnets only for the load balancer.
- [ ] Security groups: load balancer → web (3000) and API (4000); ECS → RDS (5432) only; no public database access.
- [ ] Outbound HTTPS allowed to `api.stripe.com`, `api.razorpay.com` and SES.

## 2. Database (RDS for PostgreSQL 16)

- [ ] Multi-AZ, encrypted with a KMS key, automated backups with 35-day retention, deletion protection on.
- [ ] Parameter group: `rds.force_ssl = 1`; `log_min_duration_statement = 500` to log slow queries.
- [ ] Database `veyra_sales` created; master credentials in Secrets Manager.
- [ ] `veyra_backup` role with BYPASSRLS created (docs/operations/BACKUP_AND_RESTORE.md).
- [ ] Migrations run with the migrate image as a one-off ECS task: `DATABASE_OWNER_URL` (owner) and `DB_APP_PASSWORD` (new app-role password) from Secrets Manager.
- [ ] Confirm the app role cannot bypass row-level security: `SELECT rolbypassrls FROM pg_roles WHERE rolname = 'veyra_app'` returns false.

## 3. Secrets and configuration (Secrets Manager → ECS task environment)

| Variable | Service | Value |
|---|---|---|
| `NODE_ENV` | API, worker | `production` |
| `DATABASE_URL` | API, worker | `veyra_app` connection string with `sslmode=verify-full`; add the RDS certificate bundle with `NODE_EXTRA_CA_CERTS` |
| `SESSION_SECRET` | API, worker | 48+ random characters, generated (`openssl rand -base64 48`) |
| `WEB_PUBLIC_URL`, `API_PUBLIC_URL` | API, worker | Public https addresses |
| `GATEWAY_SECRETS_KEY` | API, worker | 32 random bytes, base64; backed up (losing it means sellers re-enter gateway keys) |
| `EMAIL_TRANSPORT`, `SMTP_URL`, `EMAIL_FROM` | Worker (and API) | `smtp`, SES SMTP credentials, verified sender |
| `JOBS_ENABLED` | Worker only | `true` on exactly one task; `false` on API tasks |
| `API_ORIGIN` | Web image build argument | Internal address of the API service |

- [ ] The API refuses to start with unsafe production settings; check its log shows "Server listening" after deploy.
- [ ] No development or test gateway keys anywhere in production.
- [ ] Separate secrets per environment; nothing shared between staging and production.

## 4. Build and deploy

- [ ] CI green on `main`: verify, e2e and containers jobs.
- [ ] Images built from that commit and pushed to ECR, tagged with the commit SHA (never `latest` in task definitions).
- [ ] ECS services: API (2+ tasks across zones), worker (1 task, `JOBS_ENABLED=true`), web (2+ tasks).
- [ ] Load balancer health checks: API `/health/ready`, web `/login`.
- [ ] Migrations before the new code; migrations must work with the running version (expand, migrate, contract).

## 5. Edge and TLS

- [ ] ACM certificate; HTTPS only, HTTP redirects to HTTPS.
- [ ] CloudFront in front of the load balancer; AWS WAF managed rule sets and a rate-based rule.
- [ ] Every subdomain served over HTTPS before go-live (the web app sends HSTS with `includeSubDomains`).
- [ ] Response headers checked on the real domain: Content-Security-Policy, Strict-Transport-Security, Cross-Origin-Opener-Policy.

## 6. Email

- [ ] SES domain verified (DKIM, SPF, DMARC); production access granted (out of the sandbox).
- [ ] Send a password reset and an invoice email to a real mailbox and confirm delivery.

## 7. Payments

- [ ] Stripe test-mode checklist (docs/testing/TESTING.md) passed on staging with real test keys.
- [ ] Razorpay test-mode check passed on staging.
- [ ] Webhook endpoints reachable at `API_PUBLIC_URL/api/v1/webhooks/{provider}/{token}`; signature failures are refused.

## 8. Monitoring

- [ ] CloudWatch Logs for every service, 90-day retention.
- [ ] Alarms: load balancer 5xx rate, API p99 latency, RDS CPU and free storage, ECS task restarts.
- [ ] Error-tracking service connected (provider to be chosen).
- [ ] Someone receives the alarms.

## 9. Backups and recovery

- [ ] Restore drill from a point-in-time restore on staging; record the times in docs/operations/BACKUP_AND_RESTORE.md.
- [ ] Monthly logical backup task scheduled; first file present in S3.

## 10. Verification on staging

- [ ] Load test (docs/performance/PERFORMANCE_REPORT.md) on staging hardware; results recorded.
- [ ] Sign up, create an organization, invite a member, run lead → invoice → payment, check the customer portal link.
- [ ] Penetration test against staging; findings fixed or accepted in writing.

## 11. Rollback

- [ ] To roll back code: redeploy the previous image tags.
- [ ] Database changes are rolled forward with a corrective migration; down migrations are for development only.
- [ ] For data loss or corruption: follow "Restoring production" in docs/operations/BACKUP_AND_RESTORE.md.
