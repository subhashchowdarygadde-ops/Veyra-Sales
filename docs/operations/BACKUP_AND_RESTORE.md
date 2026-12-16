# Backup and restore

Status: **procedure and drill tool verified on a development database; the AWS setup is not yet
provisioned.** The RDS backup settings below are the target design; the drill must be repeated on
staging and then in production after go-live, and the measured times recorded here.

## What protects the data

| Layer | What it covers | Recovery point (RPO) |
|---|---|---|
| RDS automated backups with point-in-time recovery, 35-day retention, ap-south-1 | Mistakes and corruption: restore the database as it was at any second in the last 35 days | About 5 minutes (transaction logs are archived every 5 minutes) |
| RDS Multi-AZ standby | Loss of one availability zone or the primary instance | Zero; automatic failover in 1 to 2 minutes |
| Monthly logical backup (`pg_dump`) kept in S3 for 12 months, SSE-KMS, in ap-south-1 | Something PITR cannot reach: older than 35 days, or the RDS instance or account itself lost | Up to a month; it is the last resort |

All backups stay in ap-south-1 (data residency). Snapshots and the S3 bucket are encrypted with KMS.
`GATEWAY_SECRETS_KEY` (Secrets Manager) must be backed up with the same care: without it the
organizations' stored payment-gateway keys cannot be decrypted after a restore (they would have to
re-enter them; no payment data is lost).

Targets: RPO 5 minutes, recovery time (RTO) 1 hour. They are targets until a staging drill measures
them.

## The backup role

Row-level security is forced on every tenant table, so even the table owner reads nothing without
`app.org_id`. A logical backup therefore needs a role that bypasses it. Create one dedicated role,
used only by backups and drills, with its password in Secrets Manager:

```sql
CREATE ROLE veyra_backup LOGIN BYPASSRLS PASSWORD '...';
GRANT CONNECT ON DATABASE veyra_sales TO veyra_backup;
GRANT USAGE ON SCHEMA public TO veyra_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO veyra_backup;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO veyra_backup;
```

On RDS, `BYPASSRLS` is granted by the master user. Never use this role, or the master user, for the
application: the API runs as `veyra_app`, which cannot bypass row-level security.

## The restore drill

`database/scripts/backup-drill.ts` takes a `pg_dump` custom-format backup, restores it with
`pg_restore --exit-on-error --single-transaction` into a new empty database, and then checks that
the copy is the same and still safe:

- every table has the same number of rows and the same content (an MD5 checksum over every row);
- the same migrations are recorded;
- row-level security is still forced on the same tables;
- the audit log still refuses updates;
- the application role sees no organization without a tenant set, and exactly one with it.

It exits with status 1 and lists the differences if any check fails. Tests DB-BKP-001 (a drill on a
fresh database passes) and DB-BKP-002 (a changed or deleted row is detected) run in CI.

```sh
DATABASE_OWNER_URL=postgres://veyra_backup:...@<host>:5432/veyra_sales \
DRILL_TARGET_DB=veyra_sales_restore_drill \
DB_APP_PASSWORD=<veyra_app password> \
pnpm --filter @veyra-sales/database backup:drill
```

The target name must start with `veyra_sales`, it is dropped and re-created, and the role creating
it needs CREATEDB. Run drills against a staging copy or a PITR-restored instance, never by creating
a scratch database on the production instance at peak hours.

### Measured (development container)

On the performance dataset (docs/performance/PERFORMANCE_REPORT.md): 5 organizations, 67 tables,
136,528 rows, 87 MB database.

| Step | Result |
|---|---|
| Backup (`pg_dump -Fc`) | 0.7 s, 7.5 MB file |
| Restore (`pg_restore`, one transaction) | 1.1 s |
| Checks | all 67 tables identical, 11 migrations, row-level security forced on 62 tables, audit log append-only, tenant isolation confirmed |

Logical backup and restore of this size is a matter of seconds; on RDS the time to restore is
dominated by creating the instance from a snapshot (typically 10 to 20 minutes), which is what the
1-hour RTO allows for.

## Restoring production

1. Decide the point in time to restore to (just before the incident). Announce maintenance.
2. In the RDS console or CLI, restore to point in time into a **new** instance in ap-south-1, in the
   same VPC subnet group and security group, Multi-AZ, same parameter group and KMS key.
3. Run the drill's checks against it (`backup:drill` with the restored instance as source) to make
   sure it is complete and the security settings survived.
4. Stop the API and worker tasks (scale ECS services to 0) so nothing writes to the old database.
5. Point the `DATABASE_URL` secret at the new instance, then scale the services back up. Check
   `/health/ready` and sign in.
6. Keep the old instance, stopped, until the incident review is closed.
7. Record the time each step took and update this document.

To recover a single organization's mistake (for example, records deleted by a user) without rolling
back everyone, restore to a new instance as above and copy that organization's rows back with the
backup role, after the organization's owner confirms what to restore. There is no self-service
undo for deleted records; archived records can be restored in the application.

## Schedule

| When | What | Who |
|---|---|---|
| Before go-live | Drill on staging from a PITR restore; record times | Engineering |
| Monthly | Logical backup to S3 (scheduled ECS task running `pg_dump` as `veyra_backup`) | Automated |
| Quarterly | Full restore drill on staging from a production snapshot, with the checks above | Engineering |
| After any migration that changes security (row-level security, roles, audit) | Drill on staging | Engineering |

## Client tool versions

`pg_dump` and `pg_restore` must have the same major version as the server. A newer `pg_dump`
writes settings an older server rejects on restore (version 17 writes `transaction_timeout`, which
PostgreSQL 16 does not know), and an older one refuses a newer server. The drill uses
`/usr/lib/postgresql/<server major>/bin` when it exists and otherwise stops with a clear message if
the tools on `PATH` do not match. CI installs `postgresql-client-16` for this reason; when RDS is
upgraded to a new major version, upgrade the backup task's client tools with it.
