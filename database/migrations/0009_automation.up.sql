-- VEYRA Sales: notifications and workflow automation (Phase 6c, ADR-0012).
-- In-app notifications for members, the organization's automation rule settings, and a record of
-- which outbox events the notification consumer has handled (so each event notifies once).

-- ---------------------------------------------------------------- notifications
CREATE TABLE notifications (
  id                   uuid PRIMARY KEY,
  organization_id      uuid NOT NULL REFERENCES organizations(id),
  recipient_member_id  uuid NOT NULL,
  rule_key             text NOT NULL CHECK (rule_key ~ '^[a-z_]{1,40}$'),
  title                text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  body                 text NOT NULL DEFAULT '' CHECK (length(body) <= 2000),
  link_path            text CHECK (link_path IS NULL OR link_path ~ '^/[A-Za-z0-9/_-]*$'),
  subject_type         text,
  subject_id           uuid,
  -- Same key for the same recipient = the same notification: a rule never notifies twice for one
  -- situation (one overdue invoice, one stale spell of a deal, one outbox event).
  dedupe_key           text NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 200),
  emailed              boolean NOT NULL DEFAULT false,
  created_at           timestamptz NOT NULL,
  read_at              timestamptz,
  FOREIGN KEY (organization_id, recipient_member_id) REFERENCES organization_members (organization_id, id),
  UNIQUE (organization_id, recipient_member_id, dedupe_key)
);
CREATE INDEX notifications_recipient_idx ON notifications (organization_id, recipient_member_id, created_at DESC);
CREATE INDEX notifications_unread_idx ON notifications (organization_id, recipient_member_id) WHERE read_at IS NULL;

-- A notification is read once; only read_at may change, and only from empty.
CREATE FUNCTION app_notification_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.read_at IS NOT NULL OR NEW.recipient_member_id IS DISTINCT FROM OLD.recipient_member_id
     OR NEW.dedupe_key IS DISTINCT FROM OLD.dedupe_key OR NEW.title IS DISTINCT FROM OLD.title THEN
    RAISE EXCEPTION 'notification % cannot be changed this way', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER notifications_guard BEFORE UPDATE ON notifications FOR EACH ROW EXECUTE FUNCTION app_notification_guard();

-- ---------------------------------------------------------------- rules
-- Built-in rules with per-organization settings. A missing row means the rule's defaults.
CREATE TABLE automation_rules (
  organization_id  uuid NOT NULL REFERENCES organizations(id),
  rule_key         text NOT NULL CHECK (rule_key ~ '^[a-z_]{1,40}$'),
  enabled          boolean NOT NULL,
  email            boolean NOT NULL DEFAULT false,
  days             integer CHECK (days IS NULL OR days BETWEEN 1 AND 365),
  updated_at       timestamptz NOT NULL,
  updated_by       uuid REFERENCES users(id),
  PRIMARY KEY (organization_id, rule_key)
);

-- ---------------------------------------------------------------- outbox consumption
CREATE TABLE outbox_consumptions (
  organization_id  uuid NOT NULL REFERENCES organizations(id),
  consumer         text NOT NULL CHECK (consumer ~ '^[a-z_]{1,40}$'),
  event_id         uuid NOT NULL REFERENCES outbox_events(id),
  processed_at     timestamptz NOT NULL,
  PRIMARY KEY (consumer, event_id)
);

-- Organizations the automation job visits: every organization with members.
CREATE FUNCTION app_orgs_for_automation()
RETURNS TABLE (organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT DISTINCT m.organization_id FROM organization_members m WHERE m.status = 'active'
$$;
REVOKE ALL ON FUNCTION app_orgs_for_automation() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_orgs_for_automation() TO veyra_app;

-- ---------------------------------------------------------------- RLS + grants
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notifications','automation_rules','outbox_consumptions']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO veyra_app', t);
  END LOOP;
  GRANT UPDATE (read_at) ON notifications TO veyra_app;
  GRANT UPDATE (enabled, email, days, updated_at, updated_by) ON automation_rules TO veyra_app;
END $$;
