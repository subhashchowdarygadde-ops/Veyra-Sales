# ADR-0001: Modular monolith with enforced module boundaries

Status: Proposed (14 Dec 2026)

**Context.** VEYRA Sales spans CRM, catalogue, quotations, orders, invoicing, payments, credits, subscriptions, portal and reporting. Quote-to-cash workflows need strong transactional consistency (issuing an invoice, allocating a payment). The team is small and the product is pre-launch.

**Options.** (a) Microservices per domain; (b) a single unstructured monolith; (c) a modular monolith: one deployable, one database, strict module boundaries.

**Decision.** (c). One API process, one worker process, one web app, one PostgreSQL database. Each module owns its tables and exposes a public application-service interface; other modules may only call that interface. Lint rules (dependency-cruiser / eslint boundaries) fail CI on cross-module imports of internals.

**Reasoning.** ACID transactions across invoice/payment/credit without sagas; simple operations; boundaries keep a later split possible.

**Trade-offs.** Modules scale together; discipline must be enforced by tooling.

**Consequences.** Cross-module reads for reporting go through read models/views owned by `reporting`. Events are still emitted via outbox so a future split or Hub integration needs no redesign.
