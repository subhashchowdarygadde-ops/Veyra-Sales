import { randomUUID } from "node:crypto";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { migrateDown, migrateUp } from "../scripts/migrator.js";
import { asTenant, freshDatabase, seedOrg } from "./helpers.js";

/** Schema-level guarantees of migration 0003 (sales enablement). API tests cover behaviour. */
let urls: { owner: string; app: string };
let a: Awaited<ReturnType<typeof seedOrg>>;
let b: Awaited<ReturnType<typeof seedOrg>>;

const SALES_TABLES = [
  "sales_settings",
  "tax_categories",
  "tax_rates",
  "product_categories",
  "products",
  "price_lists",
  "price_list_items",
  "deal_items",
  "quotations",
  "quotation_versions",
  "sales_orders",
  "document_items",
  "document_events",
  "email_messages",
];

async function ownerQuery<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) {
  const c = new pg.Client({ connectionString: urls.owner });
  await c.connect();
  try {
    return (await c.query<T>(sql, params)).rows;
  } finally {
    await c.end();
  }
}

async function taxCategory(c: pg.Client, orgId: string, name: string) {
  const r = await c.query<{ id: string }>(
    "SELECT id FROM tax_categories WHERE organization_id = $1 AND name = $2",
    [orgId, name],
  );
  return r.rows[0]!.id;
}

beforeAll(async () => {
  urls = await freshDatabase("veyra_sales_salestest");
  // Org "a" exists before 0003 is applied, to prove the migration seeds defaults for existing tenants.
  await migrateDown({ ownerUrl: urls.owner, log: () => {} }); // 0005
  await migrateDown({ ownerUrl: urls.owner, log: () => {} }); // 0004
  await migrateDown({ ownerUrl: urls.owner, log: () => {} }); // 0003
  a = await seedOrg(urls.app, "sales-a");
  await migrateUp({ ownerUrl: urls.owner, appPassword: "test-app-password", log: () => {} });
  b = await seedOrg(urls.app, "sales-b");
});

describe("sales schema (0003)", () => {
  it("DB-SAL-001 forces row level security on every sales table", async () => {
    const rows = await ownerQuery<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ANY($1)",
      [SALES_TABLES],
    );
    expect(rows).toHaveLength(SALES_TABLES.length);
    for (const r of rows)
      expect([r.relname, r.relrowsecurity, r.relforcerowsecurity]).toEqual([r.relname, true, true]);
  });

  it("DB-SAL-002 seeds sales settings and the GST categories for organizations that existed before 0003", async () => {
    const rows = await asTenant(urls.app, a.orgId, async (c) => {
      const s = await c.query("SELECT quotation_prefix, quotation_validity_days FROM sales_settings");
      const r = await c.query<{
        name: string;
        kind: string;
        reporting_code: string | null;
        components: unknown;
        effective_from: string | null;
      }>(
        `SELECT tc.name, tc.kind, tc.reporting_code, tr.components, tr.effective_from::text
           FROM tax_categories tc LEFT JOIN tax_rates tr ON tr.tax_category_id = tc.id ORDER BY tc.name`,
      );
      return { settings: s.rows, rates: r.rows };
    });
    expect(rows.settings).toEqual([{ quotation_prefix: "QT", quotation_validity_days: 30 }]);
    // Seeded by 0003, then carried into the regime-neutral model by 0005 (rates as components,
    // nil-rated and non-GST as zero-rated and out-of-scope with their GST reporting codes).
    const gst = (rate: string) => [{ code: "GST", rate }];
    expect(rows.rates).toEqual([
      { name: "Exempt", kind: "exempt", reporting_code: null, components: null, effective_from: null },
      {
        name: "GST 0%",
        kind: "taxable",
        reporting_code: null,
        components: gst("0"),
        effective_from: "2025-09-22",
      },
      {
        name: "GST 18%",
        kind: "taxable",
        reporting_code: null,
        components: gst("18"),
        effective_from: "2025-09-22",
      },
      {
        name: "GST 40%",
        kind: "taxable",
        reporting_code: null,
        components: gst("40"),
        effective_from: "2025-09-22",
      },
      {
        name: "GST 5%",
        kind: "taxable",
        reporting_code: null,
        components: gst("5"),
        effective_from: "2025-09-22",
      },
      {
        name: "Nil rated",
        kind: "zero_rated",
        reporting_code: "nil_rated",
        components: null,
        effective_from: null,
      },
      {
        name: "Non-GST",
        kind: "out_of_scope",
        reporting_code: "non_gst",
        components: null,
        effective_from: null,
      },
    ]);
  });

  it("DB-SAL-003 rejects overlapping effective-dated rates for one tax category", async () => {
    await expect(
      asTenant(urls.app, a.orgId, async (c) => {
        const cat = await taxCategory(c, a.orgId, "GST 18%");
        await c.query(
          `INSERT INTO tax_rates (id, organization_id, tax_category_id, components, effective_from) VALUES ($1, $2, $3, '[{"code":"GST","rate":"12"}]', '2026-01-01')`,
          [randomUUID(), a.orgId, cat],
        );
      }),
    ).rejects.toThrow(/exclusion constraint/);
    // A closed earlier period does not overlap.
    await asTenant(urls.app, a.orgId, async (c) => {
      const cat = await taxCategory(c, a.orgId, "GST 18%");
      await c.query(
        `INSERT INTO tax_rates (id, organization_id, tax_category_id, components, effective_from, effective_to) VALUES ($1, $2, $3, '[{"code":"GST","rate":"12"}]', '2024-04-01', '2025-09-22')`,
        [randomUUID(), a.orgId, cat],
      );
    });
  });

  it("DB-SAL-004 keeps products tenant-scoped and refuses another tenant's tax category", async () => {
    const productId = randomUUID();
    await asTenant(urls.app, a.orgId, async (c) => {
      const cat = await taxCategory(c, a.orgId, "GST 18%");
      await c.query(
        "INSERT INTO products (id, organization_id, type, name, sku, selling_price, tax_category_id, currency) VALUES ($1, $2, 'service', 'Setup', 'SET-1', 1000, $3, 'INR')",
        [productId, a.orgId, cat],
      );
    });
    const seenByB = await asTenant(
      urls.app,
      b.orgId,
      async (c) => (await c.query("SELECT id FROM products WHERE id = $1", [productId])).rowCount,
    );
    expect(seenByB).toBe(0);
    const aCat = await asTenant(urls.app, a.orgId, (c) => taxCategory(c, a.orgId, "GST 5%"));
    await expect(
      asTenant(urls.app, b.orgId, (c) =>
        c.query(
          "INSERT INTO products (id, organization_id, type, name, selling_price, tax_category_id, currency) VALUES ($1, $2, 'goods', 'X', 1, $3, 'INR')",
          [randomUUID(), b.orgId, aCat],
        ),
      ),
    ).rejects.toThrow(/foreign key/);
    // SKUs are unique per organization, case-insensitively.
    await expect(
      asTenant(urls.app, a.orgId, async (c) => {
        const cat = await taxCategory(c, a.orgId, "GST 18%");
        await c.query(
          "INSERT INTO products (id, organization_id, type, name, sku, selling_price, tax_category_id, currency) VALUES ($1, $2, 'service', 'Setup 2', 'set-1', 1, $3, 'INR')",
          [randomUUID(), a.orgId, cat],
        );
      }),
    ).rejects.toThrow(/products_sku_uniq/);
  });

  it("DB-SAL-005 requires exactly one parent per document line and a reason for rejection", async () => {
    await expect(
      asTenant(urls.app, a.orgId, (c) =>
        c.query(
          `INSERT INTO document_items (id, organization_id, position, name, unit, quantity, unit_price, gross,
             line_discount, document_discount, taxable, taxes, tax_total, total, tax_rates)
           VALUES ($1, $2, 1, 'x', 'NOS', 1, 1, 1, 0, 0, 1, '[]', 0, 1, '[]')`,
          [randomUUID(), a.orgId],
        ),
      ),
    ).rejects.toThrow(/check constraint/);
  });

  it("DB-SAL-006 resolves a share token to its tenant only through the definer function", async () => {
    const rows = await asTenant(urls.app, null, async (c) => {
      const direct = await c.query("SELECT id FROM quotations");
      const viaFn = await c.query("SELECT * FROM app_find_quotation_share($1)", [Buffer.from("nope")]);
      return { direct: direct.rowCount, viaFn: viaFn.rowCount };
    });
    expect(rows).toEqual({ direct: 0, viaFn: 0 });
  });
});
