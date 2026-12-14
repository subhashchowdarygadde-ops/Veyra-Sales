-- Reverts 0001. Destroys all platform data: only for development and test databases.
DROP TABLE IF EXISTS idempotency_keys, outbox_events, audit_logs, gst_registrations, team_members, teams,
  invitations, member_roles, role_permissions, roles, permissions, organization_members, sessions,
  organizations, users CASCADE;
DROP FUNCTION IF EXISTS app_user_memberships(uuid), app_find_invitation(bytea), app_slug_taken(text),
  audit_logs_immutable(), set_updated_at(), app_current_org();
