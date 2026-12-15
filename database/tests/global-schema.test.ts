import { randomUUID } from "node:crypto";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { migrateDown, migrateUp } from "../scripts/migrator.js";
import { asTenant, freshDatabase, revertTo, seedOrg } from "./helpers.js";

/**
 * Migration 0005 (global foundation): India data is carried into the regime-neutral model without
 * changing any amount, stored amounts keep their currency's precision, and the reverse migration
 * refuses once non-India data exists.
 */
let urls: { owner: string; app: string };
let india: Awaited<ReturnType<typeof seedOrg>>;
const ids = {
  registered: randomUUID(),
  composition: randomUUID(),
  overseas: randomUUID(),
  invoice: randomUUID(),
  item: randomUUID(),
};

beforeAll(async () => {
  urls = await freshDatabase("veyra_sales_globaltest");
  await revertTo(urls.owner, "0004_billing");
  india = await seedOrg(urls.app, "global-india");
  await asTenant(urls.app, india.orgId, async (c) => {
    const co = (id: string, name: string, extra: string, values: unknown[]) =>
      c.query(
        `INSERT INTO companies (id, organization_id, name, owner_member_id${extra ? `, ${extra}` : ""})
         VALUES ($1, $2, $3, $4${values.map((_, i) => `, $${i + 5}`).join("")})`,
        [id, india.orgId, name, india.memberId, ...values],
      );
    await co(ids.registered, "Registered Co", "gst_treatment, gstin, state_code, pan", [
      "registered",
      "27AAPFU0939F1ZV",
      "27",
      "AAPFU0939F",
    ]);
    await co(ids.composition, "Composition Co", "gst_treatment, state_code", ["composition", "29"]);
    await co(ids.overseas, "Overseas Inc", "gst_treatment, country", ["overseas", "US"]);
    await c.query(
      `INSERT INTO invoices (id, organization_id, number, financial_year, status, company_id, owner_member_id, issue_date,
         due_date, payment_terms_days, supply_type, place_of_supply, supplier, customer, subtotal, discount_total,
         taxable_total, tax_totals, tax_total, round_off, grand_total, balance_due, issued_at)
       VALUES ($1,$2,'INV/26-27/00001','2026-27','issued',$3,$4,'2026-12-01','2026-12-31',30,'export_lut','96',
               '{"gstin":"29AAACV1234F1Z5","state_code":"29","address":{"line1":"1 MG Road","state_code":"29"}}',
               '{"name":"Overseas Inc","gst_treatment":"overseas","country":"US"}',
               1000,0,1000,'[]',0,0,1000,1000,now())`,
      [ids.invoice, india.orgId, ids.overseas, india.memberId],
    );
    await c.query(
      `INSERT INTO document_items (id, organization_id, invoice_id, position, name, hsn_sac, unit, quantity, unit_price,
         tax_category_name, gst_rate, cess_rate, gross, line_discount, document_discount, taxable, taxes, tax_total, total)
       VALUES ($1,$2,$3,1,'Spices','0910','KGS',10,100,'GST 5%',5,1,1000,0,0,1000,'[]',0,1000)`,
      [ids.item, india.orgId, ids.invoice],
    );
  });
  await migrateUp({ ownerUrl: urls.owner, appPassword: "test-app-password", log: () => {} });
});

describe("global foundation schema (0005)", () => {
  it("DB-GLB-001 carries India organizations, customers, invoices and lines into the new model unchanged", async () => {
    const data = await asTenant(urls.app, india.orgId, async (c) => ({
      org: (
        await c.query("SELECT country, tax_regime, locale, default_currency, data_region FROM organizations")
      ).rows[0],
      companies: (
        await c.query(
          `SELECT name, country, tax_status, tax_detail, tax_id_type, tax_id, region_code, other_tax_ids
             FROM companies ORDER BY name`,
        )
      ).rows,
      invoice: (
        await c.query(
          `SELECT currency, tax_regime, tax_treatment, place_of_supply_region, place_of_supply_country, grand_total::text,
                  supplier->>'tax_id' AS supplier_tax_id, supplier->>'region_code' AS supplier_region,
                  supplier->'address'->>'region_code' AS supplier_address_region
             FROM invoices`,
        )
      ).rows[0],
      item: (await c.query("SELECT item_code, tax_rates, taxable::text FROM document_items")).rows[0],
    }));
    expect(data.org).toEqual({
      country: "IN",
      tax_regime: "in_gst",
      locale: "en-IN",
      default_currency: "INR",
      data_region: "ap-south-1",
    });
    expect(data.companies).toEqual([
      {
        name: "Composition Co",
        country: "IN",
        // Saved without a GSTIN, so it is billed as unregistered from now on.
        tax_status: "unregistered",
        tax_detail: null,
        tax_id_type: null,
        tax_id: null,
        region_code: "29",
        other_tax_ids: [],
      },
      {
        name: "Overseas Inc",
        country: "US",
        tax_status: "unregistered",
        tax_detail: null,
        tax_id_type: null,
        tax_id: null,
        region_code: null,
        other_tax_ids: [],
      },
      {
        name: "Registered Co",
        country: "IN",
        tax_status: "registered",
        tax_detail: null,
        tax_id_type: "IN_GSTIN",
        tax_id: "27AAPFU0939F1ZV",
        region_code: "27",
        other_tax_ids: [{ type: "IN_PAN", value: "AAPFU0939F" }],
      },
    ]);
    expect(data.invoice).toEqual({
      currency: "INR",
      tax_regime: "in_gst",
      tax_treatment: "export_lut",
      place_of_supply_region: "96",
      place_of_supply_country: "US",
      grand_total: "1000.00",
      supplier_tax_id: "29AAACV1234F1Z5",
      supplier_region: "29",
      supplier_address_region: "29",
    });
    expect(data.item).toEqual({
      item_code: "0910",
      tax_rates: [
        { code: "GST", rate: "5" },
        { code: "CESS", rate: "1" },
      ],
      taxable: "1000.00",
    });
  });

  it("DB-GLB-002 stored amounts keep the currency's precision and never gain decimals silently", async () => {
    const co = ids.registered;
    const insert = (c: pg.Client, currency: string, amount: string) =>
      c.query(
        `INSERT INTO payments (id, organization_id, number, company_id, payment_date, amount, method, unallocated, currency)
         VALUES ($1,$2,$3,$4,'2026-12-10',$5,'bank_transfer',$5,$6) RETURNING amount::text, amount_allocated::text`,
        [randomUUID(), india.orgId, `RCT-${randomUUID().slice(0, 8)}`, co, amount, currency],
      );
    const rows = await asTenant(urls.app, india.orgId, async (c) => ({
      inr: (await insert(c, "INR", "100")).rows[0],
      kwd: (await insert(c, "KWD", "1.5")).rows[0],
      jpy: (await insert(c, "JPY", "999")).rows[0],
    }));
    expect(rows).toEqual({
      inr: { amount: "100.00", amount_allocated: "0.00" },
      kwd: { amount: "1.500", amount_allocated: "0.000" },
      jpy: { amount: "999", amount_allocated: "0" },
    });
    await expect(asTenant(urls.app, india.orgId, (c) => insert(c, "JPY", "10.5"))).rejects.toThrow(
      /more decimals than JPY allows/,
    );
    await expect(asTenant(urls.app, india.orgId, (c) => insert(c, "INR", "10.125"))).rejects.toThrow(
      /more decimals than INR allows/,
    );
  });

  it("DB-GLB-003 tax treatments must belong to the document's regime; India GST is for Indian organizations", async () => {
    await expect(
      asTenant(urls.app, india.orgId, (c) =>
        c.query("UPDATE organizations SET country = 'GB' WHERE id = $1", [india.orgId]),
      ),
    ).rejects.toThrow(/check constraint/);
    const owner = new pg.Client({ connectionString: urls.owner });
    await owner.connect();
    try {
      // A treatment from another regime (reverse charge is a VAT treatment) is refused under India GST.
      await expect(
        owner.query(
          `INSERT INTO invoices (id, organization_id, status, company_id, owner_member_id, issue_date, due_date,
             payment_terms_days, supplier, customer, subtotal, discount_total, taxable_total, tax_totals, tax_total,
             round_off, grand_total, balance_due, currency, tax_regime, tax_treatment)
           VALUES ($1,$2,'draft',$3,$4,'2026-12-01','2026-12-31',30,'{}','{}',1,0,1,'[]',0,0,1,1,'INR','in_gst','reverse_charge')`,
          [randomUUID(), india.orgId, ids.registered, india.memberId],
        ),
      ).rejects.toThrow(/tax_treatment_check/);
    } finally {
      await owner.end();
    }
  });

  it("DB-GLB-004 the reverse migration refuses once non-India data exists", async () => {
    const other = await seedOrg(urls.app, "global-uk");
    await asTenant(urls.app, other.orgId, (c) =>
      c.query(
        "UPDATE organizations SET country = 'GB', tax_regime = 'vat', locale = 'en-GB', default_currency = 'GBP', timezone = 'Europe/London'",
      ),
    );
    expect(await migrateDown({ ownerUrl: urls.owner, log: () => {} })).toBe("0006_online_payments");
    await expect(migrateDown({ ownerUrl: urls.owner, log: () => {} })).rejects.toThrow(
      /cannot be reverted: non-India data exists/,
    );
  });
});
