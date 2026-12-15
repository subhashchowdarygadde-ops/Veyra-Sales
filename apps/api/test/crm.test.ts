import { gstinCheckCharacter } from "@veyra-sales/money";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseCsv, toCsv } from "../src/modules/crm/index.js";
import { HOUR } from "../src/shared/clock.js";
import { withTenant } from "../src/shared/db.js";
import { addMember, createTestEnv, ownerWithOrg, type TestEnv } from "./helpers.js";

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv("veyra_sales_crmtest");
});
afterAll(async () => env?.close());

type Body = {
  data: any;
  meta: any;
  error?: {
    code: string;
    message: string;
    details: { field?: string; code: string; ref?: { id: string; type: string } }[];
  };
};
const body = (res: { json(): unknown }) => res.json() as Body;
type Owner = Awaited<ReturnType<typeof ownerWithOrg>>;

/** A GSTIN with a correct check character for the given state and PAN. */
const gstin = (state: string, pan: string, entity = "1") => {
  const first14 = `${state}${pan}${entity}Z`;
  return first14 + gstinCheckCharacter(first14);
};

let slugCounter = 0;
const newOrg = () => ownerWithOrg(env.app, `crm-org-${++slugCounter}`);

async function expectStatus(res: { statusCode: number; body: string }, status: number) {
  if (res.statusCode !== status) throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body}`);
}

async function createCompany(o: Owner, fields: Record<string, unknown> = {}) {
  const res = await o.client.post("/companies", {
    name: `Company ${Math.random().toString(36).slice(2, 8)}`,
    ...fields,
  });
  await expectStatus(res, 201);
  return body(res).data;
}

async function memberIdOf(o: Owner, email: string): Promise<string> {
  const members = body(await o.client.get("/members")).data as { id: string; email: string }[];
  return members.find((m) => m.email === email)!.id;
}

async function outboxTypes(orgId: string, subjectId: string): Promise<string[]> {
  return withTenant(env.db, orgId, async (tx) => {
    const { rows } = await tx.query(
      "SELECT event_type FROM outbox_events WHERE subject_id = $1 ORDER BY id",
      [subjectId],
    );
    return rows.map((r) => r.event_type);
  });
}

describe("pipelines (CRM-PIPE)", () => {
  it("CRM-PIPE-001 seeds the default 'New Business' pipeline when an organization is created", async () => {
    const o = await newOrg();
    const pipelines = body(await o.client.get("/pipelines")).data;
    expect(pipelines).toHaveLength(1);
    expect(pipelines[0]).toMatchObject({ name: "New Business", is_default: true });
    expect(pipelines[0].stages.map((s: any) => [s.name, s.probability, s.kind])).toEqual([
      ["Qualification", "10.00", "open"],
      ["Discovery", "25.00", "open"],
      ["Proposal", "50.00", "open"],
      ["Negotiation", "75.00", "open"],
      ["Closed Won", "100.00", "won"],
      ["Closed Lost", "0.00", "lost"],
    ]);
  });

  it("CRM-PIPE-002 validates pipeline structure and restricts configuration to pipeline:manage", async () => {
    const o = await newOrg();
    const bad = await o.client.post("/pipelines", {
      name: "Renewals",
      stages: [
        { name: "Open", probability: 20, kind: "open" },
        { name: "Lost", probability: 0, kind: "lost" },
        { name: "Other", probability: 30, kind: "open" },
      ],
    });
    expect(bad.statusCode).toBe(422);
    expect(body(bad).error!.message).toMatch(/exactly one won stage/);

    const good = await o.client.post("/pipelines", {
      name: "Renewals",
      stages: [
        { name: "Due", probability: 40, kind: "open" },
        { name: "Renewed", probability: 100, kind: "won" },
        { name: "Churned", probability: 0, kind: "lost" },
      ],
    });
    await expectStatus(good, 201);

    const rep = await addMember(env.app, o, "sales_rep", "Pipe Rep");
    expect((await rep.client.post("/pipelines", body(good).data)).statusCode).toBe(422); // unknown keys rejected
    const forbidden = await rep.client.post(`/pipelines/${body(good).data.id}/stages`, {
      name: "Quote",
      probability: 60,
    });
    expect(forbidden.statusCode).toBe(403);
  });

  it("CRM-PIPE-003 refuses to archive a stage that still holds deals", async () => {
    const o = await newOrg();
    const company = await createCompany(o);
    const deal = body(await o.client.post("/deals", { name: "D", company_id: company.id })).data;
    const res = await o.client.post(`/pipeline-stages/${deal.stage_id}/archive`);
    expect(res.statusCode).toBe(409);
    const pipeline = body(await o.client.get("/pipelines")).data[0];
    const won = pipeline.stages.find((s: any) => s.kind === "won");
    expect((await o.client.post(`/pipeline-stages/${won.id}/archive`)).statusCode).toBe(409);
  });
});

describe("companies and contacts (CRM-CO / CRM-CT)", () => {
  it("CRM-CO-001 validates the GSTIN checksum and derives state code and PAN from it", async () => {
    const o = await newOrg();
    const valid = gstin("29", "AABCA1234Z");
    const company = await createCompany(o, {
      name: "Acme Karnataka",
      tax_status: "registered",
      tax_id: valid,
    });
    expect(company).toMatchObject({
      tax_id: valid,
      region_code: "29",
      other_tax_ids: [{ type: "IN_PAN", value: "AABCA1234Z" }],
      tax_status: "registered",
    });

    const broken = valid.slice(0, 14) + (valid[14] === "A" ? "B" : "A");
    const res = await o.client.post("/companies", {
      name: "Broken",
      tax_status: "registered",
      tax_id: broken,
    });
    expect(res.statusCode).toBe(422);
    expect(body(res).error!.details[0]).toMatchObject({ field: "tax_id", code: "gstin_checksum" });

    const missing = await o.client.post("/companies", { name: "No GSTIN", tax_status: "registered" });
    expect(missing.statusCode).toBe(422);
    expect(body(missing).error!.details[0]).toMatchObject({ field: "tax_id", code: "required" });

    const mismatch = await o.client.post("/companies", {
      name: "Mismatch",
      tax_id: gstin("27", "AABCM1234Z"),
      region_code: "29",
    });
    expect(mismatch.statusCode).toBe(422);
  });

  it("CRM-CO-002 blocks a second company with the same GSTIN and warns on similar names", async () => {
    const o = await newOrg();
    const g = gstin("27", "AABCB5678Q");
    const first = await createCompany(o, {
      name: "Bharat Steel Industries",
      tax_status: "registered",
      tax_id: g,
      website: "https://www.bharatsteel.in",
    });
    const sameGstin = await o.client.post("/companies", {
      name: "Totally Different",
      tax_status: "registered",
      tax_id: g,
      confirm_duplicate: true,
    });
    expect(sameGstin.statusCode).toBe(409);
    expect(body(sameGstin).error!.details[0]).toMatchObject({
      code: "duplicate",
      ref: { id: first.id, type: "company" },
    });

    const similar = await o.client.post("/companies", { name: "Bharat Steel Industry" });
    expect(similar.statusCode).toBe(409);
    expect(body(similar).error!.details[0]).toMatchObject({
      code: "possible_duplicate",
      ref: { id: first.id },
    });

    const sameDomain = await o.client.post("/companies", {
      name: "BSI Exports",
      website: "bharatsteel.in/contact",
    });
    expect(sameDomain.statusCode).toBe(409);

    const confirmed = await o.client.post("/companies", {
      name: "Bharat Steel Industry",
      confirm_duplicate: true,
    });
    expect(confirmed.statusCode).toBe(201);
  });

  it("CRM-CO-003 updates with field-level audit and re-validates GST on change", async () => {
    const o = await newOrg();
    const company = await createCompany(o, { name: "Kaveri Foods" });
    const g = gstin("33", "AABCK9876L");
    const res = await o.client.patch(`/companies/${company.id}`, {
      tax_status: "registered",
      tax_id: g,
      payment_terms_days: 30,
      credit_limit: "500000",
    });
    await expectStatus(res, 200);
    expect(body(res).data).toMatchObject({
      region_code: "33",
      payment_terms_days: 30,
      credit_limit: "500000.00",
    });
    const bad = await o.client.patch(`/companies/${company.id}`, { tax_id: null });
    expect(bad.statusCode).toBe(422); // registered treatment still needs a GSTIN
    const audit = body(await o.client.get(`/audit-logs?entity_id=${company.id}`)).data;
    expect(audit.map((a: any) => a.action)).toEqual(["company.updated", "company.created"]);
    expect(audit[0].changes.tax_id).toEqual({ from: null, to: g });
  });

  it("CRM-CO-004 manages addresses with one default per kind and Indian state validation", async () => {
    const o = await newOrg();
    const company = await createCompany(o);
    const a1 = body(
      await o.client.post(`/companies/${company.id}/addresses`, {
        kind: "billing",
        line1: "1 MG Road",
        city: "Bengaluru",
        region_code: "29",
        postal_code: "560001",
      }),
    ).data;
    expect(a1.is_default).toBe(true);
    const a2 = body(
      await o.client.post(`/companies/${company.id}/addresses`, {
        kind: "billing",
        line1: "2 Residency Rd",
        city: "Bengaluru",
        region_code: "29",
        is_default: true,
      }),
    ).data;
    expect(a2.is_default).toBe(true);
    const full = body(await o.client.get(`/companies/${company.id}`)).data;
    expect(full.addresses.filter((a: any) => a.is_default)).toHaveLength(1);
    expect(
      (await o.client.post(`/companies/${company.id}/addresses`, { kind: "shipping", line1: "x", city: "y" }))
        .statusCode,
    ).toBe(422);
    expect((await o.client.delete(`/addresses/${a1.id}`)).statusCode).toBe(204);
  });

  it("CRM-CT-001 makes the first contact primary and rejects duplicate emails", async () => {
    const o = await newOrg();
    const company = await createCompany(o);
    const c1 = body(
      await o.client.post("/contacts", {
        company_id: company.id,
        first_name: "Asha",
        email: "asha@kaveri.in",
      }),
    ).data;
    expect(c1.is_primary).toBe(true);
    const c2 = body(
      await o.client.post("/contacts", { company_id: company.id, first_name: "Vikram", is_primary: true }),
    ).data;
    expect(c2.is_primary).toBe(true);
    expect(body(await o.client.get(`/contacts/${c1.id}`)).data.is_primary).toBe(false);
    const dup = await o.client.post("/contacts", { first_name: "Other", email: "ASHA@kaveri.in" });
    expect(dup.statusCode).toBe(409);
    expect(body(dup).error!.details[0]).toMatchObject({
      field: "email",
      code: "duplicate",
      ref: { id: c1.id },
    });
  });
});

describe("leads (CRM-LD)", () => {
  it("CRM-LD-001 numbers leads per organization and flags possible duplicates", async () => {
    const o = await newOrg();
    const l1 = body(
      await o.client.post("/leads", {
        first_name: "Neha",
        email: "neha@sunrise.in",
        phone: "+91 98450 00001",
      }),
    ).data;
    expect(l1).toMatchObject({ number: "LD-00001", status: "new" });
    const dup = await o.client.post("/leads", { first_name: "N.", email: "neha@sunrise.in" });
    expect(dup.statusCode).toBe(409);
    expect(body(dup).error!.details[0]).toMatchObject({
      code: "possible_duplicate",
      ref: { id: l1.id, type: "lead" },
    });
    const phoneDup = await o.client.post("/leads", { first_name: "Neha 2", phone: "+91 98450 00001" });
    expect(phoneDup.statusCode).toBe(409);
    const confirmed = body(
      await o.client.post("/leads", { first_name: "N.", email: "neha@sunrise.in", confirm_duplicate: true }),
    ).data;
    expect(confirmed.number).toBe("LD-00002");

    const other = await newOrg();
    expect(body(await other.client.post("/leads", { first_name: "X" })).data.number).toBe("LD-00001");
  });

  it("CRM-LD-002 requires a reason to mark a lead lost and only converts qualified leads", async () => {
    const o = await newOrg();
    const lead = body(
      await o.client.post("/leads", { first_name: "Ravi", company_name: "Ravi Traders" }),
    ).data;
    const lost = await o.client.patch(`/leads/${lead.id}`, { status: "lost" });
    expect(lost.statusCode).toBe(422);
    expect(body(lost).error!.details[0]).toMatchObject({ field: "lost_reason" });
    const res = await o.client.post(`/leads/${lead.id}/convert`, {
      company: { mode: "new" },
      contact: { mode: "new" },
    });
    expect(res.statusCode).toBe(409);
    expect(body(res).error!.code).toBe("invalid_state_transition");
  });

  it("CRM-LD-003 scenario 1: converts a qualified lead into a company, contact and deal without duplicates", async () => {
    const o = await newOrg();
    const g = gstin("29", "AABCS4321K");
    const lead = body(
      await o.client.post("/leads", {
        first_name: "Meera",
        last_name: "Iyer",
        company_name: "Sunrise Textiles",
        email: "meera@sunrisetextiles.in",
        phone: "+91 99000 11111",
        job_title: "Purchase Head",
        source: "website",
        region_code: "29",
      }),
    ).data;
    const task = body(
      await o.client.post("/activities", {
        type: "call",
        title: "Intro call",
        lead_id: lead.id,
        due_at: "2026-12-15T05:00:00Z",
      }),
    ).data;
    await expectStatus(await o.client.patch(`/leads/${lead.id}`, { status: "qualified" }), 200);

    const res = await o.client.post(`/leads/${lead.id}/convert`, {
      company: { mode: "new", tax_status: "registered", tax_id: g },
      contact: { mode: "new" },
      deal: { name: "Sunrise uniforms FY27", value: "450000.00", expected_close_date: "2027-01-31" },
    });
    await expectStatus(res, 200);
    const out = body(res).data;
    expect(out.lead).toMatchObject({
      status: "converted",
      converted_company_id: out.company.id,
      converted_contact_id: out.contact.id,
      converted_deal_id: out.deal.id,
    });
    expect(out.company).toMatchObject({
      name: "Sunrise Textiles",
      tax_id: g,
      region_code: "29",
      domain: "sunrisetextiles.in",
    });
    expect(out.contact).toMatchObject({
      first_name: "Meera",
      email: "meera@sunrisetextiles.in",
      company_id: out.company.id,
      is_primary: true,
    });
    expect(out.deal).toMatchObject({
      number: "DL-00001",
      value: "450000.00",
      stage_name: "Qualification",
      lead_id: lead.id,
      primary_contact_id: out.contact.id,
    });

    // The lead's activity now shows on the customer record.
    expect(body(await o.client.get(`/activities/${task.id}`)).data).toMatchObject({
      company_id: out.company.id,
      contact_id: out.contact.id,
      deal_id: out.deal.id,
    });
    // Converted leads are read-only and cannot be converted twice.
    expect((await o.client.patch(`/leads/${lead.id}`, { first_name: "M" })).statusCode).toBe(409);
    expect(
      (
        await o.client.post(`/leads/${lead.id}/convert`, {
          company: { mode: "existing", id: out.company.id },
          contact: { mode: "existing", id: out.contact.id },
        })
      ).statusCode,
    ).toBe(409);
    // Exactly one company and one contact exist: no duplicates were created.
    expect(body(await o.client.get("/companies")).data).toHaveLength(1);
    expect(body(await o.client.get("/contacts")).data).toHaveLength(1);
    expect(await outboxTypes(o.orgId, lead.id)).toEqual([
      "lead.created",
      "lead.status_changed",
      "lead.converted",
    ]);
    expect(await outboxTypes(o.orgId, out.deal.id)).toEqual(["deal.created"]);
  });

  it("CRM-LD-004 refuses to create a duplicate contact or company during conversion; existing records can be reused", async () => {
    const o = await newOrg();
    const g = gstin("07", "AABCD1111E");
    const company = await createCompany(o, { name: "Delhi Pharma", tax_status: "registered", tax_id: g });
    const contact = body(
      await o.client.post("/contacts", {
        company_id: company.id,
        first_name: "Kabir",
        email: "kabir@delhipharma.in",
      }),
    ).data;
    const lead = body(
      await o.client.post("/leads", {
        first_name: "Kabir",
        email: "kabir@delhipharma.in",
        company_name: "Delhi Pharma",
        status: "qualified",
        confirm_duplicate: true,
      }),
    ).data;

    const dupContact = await o.client.post(`/leads/${lead.id}/convert`, {
      company: { mode: "existing", id: company.id },
      contact: { mode: "new" },
    });
    expect(dupContact.statusCode).toBe(409);
    expect(body(dupContact).error!.details[0]).toMatchObject({ field: "email", ref: { id: contact.id } });

    const dupCompany = await o.client.post(`/leads/${lead.id}/convert`, {
      company: { mode: "new", tax_status: "registered", tax_id: g },
      contact: { mode: "existing", id: contact.id },
    });
    expect(dupCompany.statusCode).toBe(409);
    expect(body(dupCompany).error!.details[0]).toMatchObject({ field: "tax_id", ref: { id: company.id } });

    const similar = await o.client.post(`/leads/${lead.id}/convert`, {
      company: { mode: "new" },
      contact: { mode: "existing", id: contact.id },
    });
    expect(similar.statusCode).toBe(409);
    expect(body(similar).error!.details[0]!.code).toBe("possible_duplicate");

    const ok = await o.client.post(`/leads/${lead.id}/convert`, {
      company: { mode: "existing", id: company.id },
      contact: { mode: "existing", id: contact.id },
    });
    await expectStatus(ok, 200);
    expect(body(ok).data.deal).toBeNull();
    expect(body(await o.client.get("/contacts")).data).toHaveLength(1);
  });

  it("CRM-LD-005 paginates with a cursor and filters by status, search and tag", async () => {
    const o = await newOrg();
    for (let i = 0; i < 5; i++)
      await o.client.post("/leads", { first_name: `Page${i}`, tags: i % 2 ? ["hot"] : [] });
    await o.client.post("/leads", { first_name: "Zed", status: "contacted" });
    const p1 = body(await o.client.get("/leads?limit=4"));
    expect(p1.data).toHaveLength(4);
    expect(p1.meta.has_more).toBe(true);
    const p2 = body(await o.client.get(`/leads?limit=4&cursor=${p1.meta.next_cursor}`));
    expect(p2.data).toHaveLength(2);
    expect(p2.meta.has_more).toBe(false);
    const ids = new Set([...p1.data, ...p2.data].map((l: any) => l.id));
    expect(ids.size).toBe(6);
    expect(body(await o.client.get("/leads?status=contacted")).data.map((l: any) => l.first_name)).toEqual([
      "Zed",
    ]);
    expect(body(await o.client.get("/leads?q=page3")).data).toHaveLength(1);
    expect(body(await o.client.get("/leads?tag=hot")).data).toHaveLength(2);
    expect((await o.client.get("/leads?cursor=garbage")).statusCode).toBe(422);
  });
});

describe("deals (CRM-DL)", () => {
  it("CRM-DL-001 moves through stages with history; won needs a value, lost needs a reason", async () => {
    const o = await newOrg();
    const company = await createCompany(o, { name: "Orbit Logistics" });
    const deal = body(await o.client.post("/deals", { name: "Fleet tracking", company_id: company.id })).data;
    expect(deal).toMatchObject({
      number: "DL-00001",
      status: "open",
      value: "0.00",
      stage_name: "Qualification",
    });
    const stages = body(await o.client.get("/pipelines")).data[0].stages;
    const byName = (n: string) => stages.find((s: any) => s.name === n).id;

    await expectStatus(await o.client.post(`/deals/${deal.id}/move`, { stage_id: byName("Proposal") }), 200);
    const noValue = await o.client.post(`/deals/${deal.id}/move`, { stage_id: byName("Closed Won") });
    expect(noValue.statusCode).toBe(422);
    expect(body(noValue).error!.details[0]).toMatchObject({ field: "value" });
    const noReason = await o.client.post(`/deals/${deal.id}/move`, { stage_id: byName("Closed Lost") });
    expect(noReason.statusCode).toBe(422);

    await expectStatus(await o.client.patch(`/deals/${deal.id}`, { value: "125000.50" }), 200);
    env.clock.advance(2 * HOUR);
    const won = body(await o.client.post(`/deals/${deal.id}/move`, { stage_id: byName("Closed Won") })).data;
    expect(won).toMatchObject({ status: "won", stage_kind: "won", value: "125000.50", lost_reason: null });
    expect(won.won_at).not.toBeNull();
    expect(body(await o.client.get(`/companies/${company.id}`)).data.account_type).toBe("customer");

    // Reopen, then lose it.
    await expectStatus(
      await o.client.post(`/deals/${deal.id}/move`, { stage_id: byName("Negotiation") }),
      200,
    );
    const lost = body(
      await o.client.post(`/deals/${deal.id}/move`, {
        stage_id: byName("Closed Lost"),
        lost_reason: "Budget cut",
      }),
    ).data;
    expect(lost).toMatchObject({ status: "lost", won_at: null, lost_reason: "Budget cut" });

    const history = body(await o.client.get(`/deals/${deal.id}/history`)).data;
    expect(history.map((h: any) => h.to_stage_name)).toEqual([
      "Qualification",
      "Proposal",
      "Closed Won",
      "Negotiation",
      "Closed Lost",
    ]);
    expect(await outboxTypes(o.orgId, deal.id)).toEqual([
      "deal.created",
      "deal.stage_changed",
      "deal.stage_changed",
      "deal.won",
      "deal.stage_changed",
      "deal.stage_changed",
      "deal.lost",
    ]);
  });

  it("CRM-DL-002 rejects float-like or over-precise amounts and contacts from another company", async () => {
    const o = await newOrg();
    const a = await createCompany(o, { name: "Alpha Co" });
    const b = await createCompany(o, { name: "Beta Corp" });
    const bContact = body(await o.client.post("/contacts", { company_id: b.id, first_name: "Bina" })).data;
    expect((await o.client.post("/deals", { name: "X", company_id: a.id, value: "10.555" })).statusCode).toBe(
      422,
    );
    expect((await o.client.post("/deals", { name: "X", company_id: a.id, value: 100 })).statusCode).toBe(422);
    expect((await o.client.post("/deals", { name: "X", company_id: a.id, value: "1e5" })).statusCode).toBe(
      422,
    );
    const wrong = await o.client.post("/deals", {
      name: "X",
      company_id: a.id,
      primary_contact_id: bContact.id,
    });
    expect(wrong.statusCode).toBe(422);
    expect(body(wrong).error!.details[0]).toMatchObject({
      field: "primary_contact_id",
      code: "company_mismatch",
    });
  });

  it("CRM-DL-003 board shows per-stage counts, totals and weighted values computed in decimal", async () => {
    const o = await newOrg();
    const company = await createCompany(o);
    const pipeline = body(await o.client.get("/pipelines")).data[0];
    const proposal = pipeline.stages.find((s: any) => s.name === "Proposal").id;
    for (const value of ["100000.10", "200000.20", "0.05"])
      await expectStatus(
        await o.client.post("/deals", {
          name: `D ${value}`,
          company_id: company.id,
          stage_id: proposal,
          value,
        }),
        201,
      );
    // A USD deal is totalled on its own line, never added to the rupee total. 10.01 × 50% = 5.005 → 5.01.
    await expectStatus(
      await o.client.post("/deals", {
        name: "D USD",
        company_id: company.id,
        stage_id: proposal,
        value: "10.01",
        currency: "USD",
      }),
      201,
    );
    const board = body(await o.client.get(`/pipelines/${pipeline.id}/board`)).data;
    const col = board.stages.find((s: any) => s.id === proposal);
    expect(col).toMatchObject({
      deal_count: 4,
      totals: [
        { currency: "INR", value: "300000.35", weighted_value: "150000.18" },
        { currency: "USD", value: "10.01", weighted_value: "5.01" },
      ],
    });
    expect(col.deals).toHaveLength(4);
    expect(board.stages.find((s: any) => s.name === "Qualification").deal_count).toBe(0);
  });
});

describe("record visibility and tenant isolation (CRM-VIS / CRM-TEN)", () => {
  it("CRM-VIS-001 scenario 7: reps see their own records, managers their team's, owners everything", async () => {
    const o = await newOrg();
    const rep1 = await addMember(env.app, o, "sales_rep", "Rep One");
    const rep2 = await addMember(env.app, o, "sales_rep", "Rep Two");
    const manager = await addMember(env.app, o, "sales_manager", "Manager Mona");
    const team = body(await o.client.post("/teams", { name: "South" })).data;
    await expectStatus(
      await o.client.put(`/teams/${team.id}/members`, {
        members: [
          { member_id: rep1.memberId, is_manager: false },
          { member_id: manager.memberId, is_manager: true },
        ],
      }),
      200,
    );

    const lead = body(await rep1.client.post("/leads", { first_name: "Rep1 Lead" })).data;
    expect(lead.owner_member_id).toBe(rep1.memberId);
    const rep2Lead = body(await rep2.client.post("/leads", { first_name: "Rep2 Lead" })).data;

    // rep2 cannot see or touch rep1's lead (404, not 403, so ids cannot be probed).
    expect(body(await rep2.client.get("/leads")).data.map((l: any) => l.id)).toEqual([rep2Lead.id]);
    expect((await rep2.client.get(`/leads/${lead.id}`)).statusCode).toBe(404);
    expect((await rep2.client.patch(`/leads/${lead.id}`, { first_name: "Hijack" })).statusCode).toBe(404);

    // The manager sees the team's records but not rep2's.
    const managerView = body(await manager.client.get("/leads")).data.map((l: any) => l.id);
    expect(managerView).toContain(lead.id);
    expect(managerView).not.toContain(rep2Lead.id);
    expect((await manager.client.patch(`/leads/${lead.id}`, { status: "contacted" })).statusCode).toBe(200);

    // The owner sees everything.
    expect(body(await o.client.get("/leads")).data.map((l: any) => l.id)).toEqual(
      expect.arrayContaining([lead.id, rep2Lead.id]),
    );

    // A rep cannot hand a lead to someone else; the manager can reassign within the team only.
    expect(
      (await rep1.client.patch(`/leads/${lead.id}`, { owner_member_id: rep2.memberId })).statusCode,
    ).toBe(403);
    expect(
      (await manager.client.patch(`/leads/${lead.id}`, { owner_member_id: rep2.memberId })).statusCode,
    ).toBe(403);
    const ownerId = await memberIdOf(o, o.email);
    expect((await o.client.patch(`/leads/${lead.id}`, { owner_member_id: rep2.memberId })).statusCode).toBe(
      200,
    );
    expect((await rep1.client.get(`/leads/${lead.id}`)).statusCode).toBe(404);
    expect(ownerId).toBeTruthy();

    // Billing roles have no lead access at all.
    const billing = await addMember(env.app, o, "billing_executive", "Bill Exec");
    expect((await billing.client.get("/leads")).statusCode).toBe(403);
    // Reps may not export or import.
    expect((await rep1.client.get("/exports/leads")).statusCode).toBe(403);
  });

  it("CRM-TEN-001 another organization cannot read or link to these records", async () => {
    const a = await newOrg();
    const b = await newOrg();
    const company = await createCompany(a, { name: "Tenant A Corp" });
    const lead = body(await a.client.post("/leads", { first_name: "A lead" })).data;
    const deal = body(await a.client.post("/deals", { name: "A deal", company_id: company.id })).data;

    for (const url of [
      `/companies/${company.id}`,
      `/companies/${company.id}/overview`,
      `/leads/${lead.id}`,
      `/deals/${deal.id}`,
    ])
      expect((await b.client.get(url)).statusCode).toBe(404);
    expect((await b.client.post(`/deals/${deal.id}/move`, { stage_id: deal.stage_id })).statusCode).toBe(404);
    expect((await b.client.post("/deals", { name: "steal", company_id: company.id })).statusCode).toBe(422);
    expect(
      (await b.client.post("/activities", { type: "task", title: "x", lead_id: lead.id })).statusCode,
    ).toBe(422);
    expect((await b.client.post("/contacts", { first_name: "x", company_id: company.id })).statusCode).toBe(
      422,
    );
    const bPipeline = body(await b.client.get("/pipelines")).data[0];
    expect(
      (await a.client.post(`/deals/${deal.id}/move`, { stage_id: bPipeline.stages[1].id })).statusCode,
    ).toBe(404);
    expect(body(await b.client.get("/companies")).data).toHaveLength(0);
  });
});

describe("activities and Customer 360 (CRM-ACT / CRM-360)", () => {
  it("CRM-ACT-001 groups open activities into today, overdue and upcoming in the organization's timezone", async () => {
    const o = await newOrg();
    const company = await createCompany(o);
    env.clock.set(new Date("2026-12-14T09:00:00Z")); // 14:30 IST
    const mk = (title: string, due_at: string) =>
      o.client.post("/activities", { type: "task", title, company_id: company.id, due_at });
    await mk("overdue", "2026-12-13T10:00:00Z");
    await mk("later today IST", "2026-12-14T17:00:00Z"); // 22:30 IST, still today
    await mk("earlier today", "2026-12-14T04:00:00Z"); // 09:30 IST, today and already overdue
    await mk("tomorrow IST", "2026-12-14T19:00:00Z"); // 00:30 IST on 15 Dec
    await o.client.post("/activities", { type: "note", title: "Met at expo", company_id: company.id });

    const titles = async (view: string) =>
      body(await o.client.get(`/activities?view=${view}`)).data.map((a: any) => a.title);
    expect(await titles("today")).toEqual(["earlier today", "later today IST"]);
    expect(await titles("overdue")).toEqual(["overdue", "earlier today"]);
    expect(await titles("upcoming")).toEqual(["tomorrow IST"]);
    expect(await titles("my")).not.toContain("Met at expo");
    expect(body(await o.client.get("/activities/summary")).data).toEqual({
      overdue: 2,
      today: 2,
      upcoming: 1,
      open: 4,
    });
  });

  it("CRM-ACT-002 requires context, completes with outcome and stamps the lead's last contact", async () => {
    const o = await newOrg();
    const orphan = await o.client.post("/activities", { type: "task", title: "Orphan" });
    expect(orphan.statusCode).toBe(422);
    const lead = body(await o.client.post("/leads", { first_name: "Call me" })).data;
    const call = body(
      await o.client.post("/activities", { type: "call", title: "Discovery call", lead_id: lead.id }),
    ).data;
    env.clock.set(new Date("2026-12-14T11:00:00Z"));
    const done = body(
      await o.client.post(`/activities/${call.id}/complete`, { outcome: "Interested, send proposal" }),
    ).data;
    expect(done).toMatchObject({ status: "completed", outcome: "Interested, send proposal" });
    expect(new Date(done.completed_at).toISOString()).toBe("2026-12-14T11:00:00.000Z");
    expect(new Date(body(await o.client.get(`/leads/${lead.id}`)).data.last_contacted_at).toISOString()).toBe(
      "2026-12-14T11:00:00.000Z",
    );
    const reopened = body(await o.client.post(`/activities/${call.id}/reopen`)).data;
    expect(reopened).toMatchObject({ status: "open", completed_at: null });
    const note = body(
      await o.client.post("/activities", { type: "note", title: "FYI", lead_id: lead.id }),
    ).data;
    expect((await o.client.post(`/activities/${note.id}/complete`)).statusCode).toBe(409);
  });

  it("CRM-360-001 shows the account's contacts, deals, totals and timeline, and no invented billing figures", async () => {
    const o = await newOrg();
    const company = await createCompany(o, { name: "Lotus Hotels" });
    const contact = body(
      await o.client.post("/contacts", { company_id: company.id, first_name: "Lata" }),
    ).data;
    const stages = body(await o.client.get("/pipelines")).data[0].stages;
    const won = stages.find((s: any) => s.kind === "won").id;
    const d1 = body(
      await o.client.post("/deals", { name: "Linen", company_id: company.id, value: "1000.10" }),
    ).data;
    await o.client.post("/deals", { name: "Towels", company_id: company.id, value: "2000.20" });
    await o.client.post(`/deals/${d1.id}/move`, { stage_id: won });
    await o.client.post("/activities", { type: "meeting", title: "QBR", contact_id: contact.id });

    const view = body(await o.client.get(`/companies/${company.id}/overview`)).data;
    expect(view.company.account_type).toBe("customer");
    expect(view.contacts.map((c: any) => c.first_name)).toEqual(["Lata"]);
    // Deal values are totalled per currency, never added across currencies.
    expect(view.deals.open).toEqual({ count: 1, totals: [{ currency: "INR", value: "2000.20" }] });
    expect(view.deals.won).toEqual({ count: 1, totals: [{ currency: "INR", value: "1000.10" }] });
    expect(view.activities.map((a: any) => a.title)).toEqual(["QBR"]);
    expect(view.billing).toBeUndefined(); // served by /companies/:id/billing-summary
  });
});

describe("CSV import and export (CRM-CSV)", () => {
  it("CRM-CSV-001 exports visible records and neutralises spreadsheet formulas", async () => {
    const o = await newOrg();
    await createCompany(o, { name: '=HYPERLINK("http://evil","x")', tags: ["vip"] });
    await createCompany(o, { name: "Plain, Name Ltd", confirm_duplicate: true });
    const res = await o.client.get("/exports/companies");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    expect(res.headers["content-disposition"]).toMatch(/attachment; filename="companies-/);
    const rows = parseCsv(res.body);
    expect(rows[0]![0]).toBe("name");
    const names = rows.slice(1).map((r) => r[0]);
    expect(names).toContain('\'=HYPERLINK("http://evil","x")');
    expect(names).toContain("Plain, Name Ltd");
    expect(rows.find((r) => r[0]!.startsWith("'="))!.at(-1)).toBe("vip");
  });

  it("CRM-CSV-002 imports leads with a dry run, row errors and duplicate detection", async () => {
    const o = await newOrg();
    await o.client.post("/leads", { first_name: "Existing", email: "existing@acme.in" });
    const csv = [
      "First Name,Last Name,Email,Phone,Company Name,State Code,Favourite Colour",
      "Anil,Kumar,anil@acme.in,+91 90000 00001,Acme,29,blue",
      ",NoFirst,nofirst@acme.in,,,,",
      "Dup,InFile,anil@acme.in,,,,",
      "Old,Lead,existing@acme.in,,,,",
      'Quoted,"Shah, Jr",quoted@acme.in,,"Shah & Sons, Pune",27,',
      "Bad,State,bad@acme.in,,,99,",
    ].join("\n");
    const dry = body(await o.client.post("/leads/import", { csv, dry_run: true })).data;
    expect(dry.summary).toMatchObject({
      dry_run: true,
      total_rows: 6,
      created: 0,
      valid: 2,
      errors: 2,
      duplicates: 2,
      ignored_columns: ["favourite_colour"],
    });
    expect(body(await o.client.get("/leads")).data).toHaveLength(1);

    const real = body(await o.client.post("/leads/import", { csv, dry_run: false })).data;
    expect(real.summary).toMatchObject({ created: 2, errors: 2, duplicates: 2 });
    expect(real.rows.find((r: any) => r.row === 3)).toMatchObject({
      status: "error",
      messages: ["first_name is required"],
    });
    const leads = body(await o.client.get("/leads?q=shah")).data;
    expect(leads[0]).toMatchObject({
      last_name: "Shah, Jr",
      company_name: "Shah & Sons, Pune",
      region_code: "27",
      source: "import",
    });
  });

  it("CRM-CSV-003 CSV helpers round-trip quotes, commas, newlines and prefix risky cells", () => {
    const csv = toCsv(
      ["a", "b"],
      [
        { a: 'He said "hi"', b: "line1\nline2" },
        { a: "+919876", b: "@SUM(A1)" },
      ],
    );
    expect(csv.startsWith("﻿")).toBe(true);
    expect(parseCsv(csv)).toEqual([
      ["a", "b"],
      ['He said "hi"', "line1\nline2"],
      ["'+919876", "'@SUM(A1)"],
    ]);
    expect(() => parseCsv('"unterminated')).toThrow(/unclosed quote/);
  });
});
