# Deployment (AWS Mumbai, ap-south-1)

Status: **target design, not yet provisioned.** Nothing has been deployed. Production readiness will be reported in a release readiness report (Phase 7).

## Target topology

| Component | AWS service | Notes |
|---|---|---|
| API, worker | ECS on Fargate (2+ tasks across AZs) behind an Application Load Balancer | Container images in ECR, built by CI |
| Web | ECS Fargate (Next.js server) or Amplify Hosting | Same ALB/CloudFront |
| Database | Amazon RDS for PostgreSQL 16, Multi-AZ | Automated backups (PITR, 35-day retention), encryption at rest (KMS) |
| Files (PDFs, attachments) | S3 (private, SSE-KMS), signed URLs | Phase 3+ |
| Email | Amazon SES (ap-south-1) | Phase 4+, pending provider decision |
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

## Backups and recovery

RDS automated backups + PITR; quarterly restore drill into staging with documented RTO/RPO (target RPO ≤ 5 min, RTO ≤ 1 h; to be validated).
