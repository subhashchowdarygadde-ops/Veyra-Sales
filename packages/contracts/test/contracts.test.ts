import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  EVENT_CATALOGUE,
  EVENT_TYPES,
  EventContractError,
  assertEventContract,
  eventEnvelope,
  type EventDefinition,
} from "../src/index.js";
import { renderJsonSchema, renderMarkdown } from "../scripts/render.js";

const ID = "0193b8e2-7c1a-7d3e-9f00-1234567890ab";
const ID2 = "0193b8e2-7c1a-7d3e-9f00-1234567890ac";

describe("event catalogue", () => {
  it("CON-001 every event is named entity.past_tense_verb, documented, at a positive version, with a closed data object", () => {
    expect(EVENT_TYPES).toHaveLength(31);
    for (const type of EVENT_TYPES) {
      const def: EventDefinition = EVENT_CATALOGUE[type];
      expect(type).toMatch(/^[a-z][a-z_]*\.[a-z][a-z_]*$/);
      expect(type.split(".")[1]).toMatch(/(ed|^won|^lost|^paid|^sent|^past_due)$/);
      expect(def.version).toBeGreaterThanOrEqual(1);
      expect(def.description.length).toBeGreaterThan(10);
      const schema = z.toJSONSchema(def.data) as {
        type: string;
        additionalProperties: unknown;
        properties: object;
      };
      expect(schema.type).toBe("object");
      expect(schema.additionalProperties).toBe(false);
      // Every payload names its subject by id, so consumers can fetch details through the API.
      expect(Object.keys(schema.properties)).toContain(
        def.subject === "member"
          ? "member_id"
          : def.subject === "organization"
            ? "organization_id"
            : `${def.subject}_id`,
      );
    }
  });

  it("CON-002 accepts a valid payload and rejects unknown types, wrong versions, float money, missing and extra fields", () => {
    const valid = {
      invoice_id: ID,
      number: "INV-0001",
      company_id: ID2,
      grand_total: "1180.00",
      currency: "INR",
      due_date: "2026-12-31",
    };
    expect(() => assertEventContract("invoice.issued", 1, "invoice", valid)).not.toThrow();

    const bad = (type: string, version: number, subject: string, data: unknown) => {
      try {
        assertEventContract(type, version, subject, data);
      } catch (e) {
        expect(e).toBeInstanceOf(EventContractError);
        return (e as EventContractError).issues.join(" | ");
      }
      throw new Error("expected a contract error");
    };
    expect(bad("invoice.emailed", 1, "invoice", valid)).toMatch(/unknown event type/);
    expect(bad("invoice.issued", 2, "invoice", valid)).toMatch(/version 2/);
    expect(bad("invoice.issued", 1, "payment", valid)).toMatch(/subject "payment"/);
    expect(bad("invoice.issued", 1, "invoice", { ...valid, grand_total: 1180 })).toMatch(/grand_total/);
    expect(bad("invoice.issued", 1, "invoice", { ...valid, grand_total: "1,180.00" })).toMatch(
      /decimal string/,
    );
    expect(bad("invoice.issued", 1, "invoice", { ...valid, currency: "inr" })).toMatch(/currency/);
    const { due_date: _omit, ...missing } = valid;
    expect(bad("invoice.issued", 1, "invoice", missing)).toMatch(/due_date/);
    expect(bad("invoice.issued", 1, "invoice", { ...valid, customer_email: "a@b.c" })).toMatch(
      /customer_email|Unrecognized/,
    );
    expect(bad("lead.status_changed", 1, "lead", { lead_id: ID, from: "new", to: "won" })).toMatch(/to/);
  });

  it("CON-003 the envelope maps an outbox row and rejects unknown actor types", () => {
    const envelope = {
      event_id: ID,
      event_type: "deal.won",
      event_version: 1,
      source: "veyra-sales",
      org_id: ID2,
      occurred_at: "2026-12-16T10:00:00.000Z",
      actor: { type: "user", id: ID },
      subject: { type: "deal", id: ID },
      correlation_id: "req_1",
      data: {},
    };
    expect(eventEnvelope.safeParse(envelope).success).toBe(true);
    expect(eventEnvelope.safeParse({ ...envelope, actor: { type: "robot", id: null } }).success).toBe(false);
    expect(eventEnvelope.safeParse({ ...envelope, source: "veyra-desk" }).success).toBe(false);
  });

  it("CON-004 the published JSON Schema file and the catalogue document are current", () => {
    const at = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
    expect(at("../events/catalogue.schema.json"), "run `pnpm --filter @veyra-sales/contracts generate`").toBe(
      renderJsonSchema(),
    );
    expect(
      at("../../../docs/integration-contracts/event-catalogue.md"),
      "run `pnpm --filter @veyra-sales/contracts generate`",
    ).toBe(renderMarkdown());
    const published = JSON.parse(at("../events/catalogue.schema.json")) as {
      events: Record<string, unknown>;
    };
    expect(Object.keys(published.events).sort()).toEqual([...EVENT_TYPES]);
  });
});
