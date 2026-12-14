# ADR-0005: Transactional outbox for domain events

Status: Proposed (14 Dec 2026)

**Decision.** Domain events are inserted into `outbox_events` in the same transaction as the state change. A worker relays them to in-app handlers (reminders, notifications, read models) and to subscribed webhooks, at least once, with consumer dedupe by `event_id`. Envelope per `docs/integration-contracts/event-standards.md`.

**Options considered.** Publish-after-commit (loses events on crash); a message broker now (extra infra without demonstrated need).

**Consequences.** A broker can be added later behind the relay without changing producers or the envelope.
