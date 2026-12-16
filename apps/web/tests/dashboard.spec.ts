import { expect, test, type Page } from "@playwright/test";

/**
 * E2E-DSH-001: the role-aware dashboard. An owner with a deal, a sent quotation and an invoice
 * due in 5 days sees the sales and billing tiles and the action center, changes the period, and
 * opens an invoice from the action center.
 */
const PASSWORD = "correct-horse-battery";
const stamp = Date.now();

async function api<T>(page: Page, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const csrf = (await page.context().cookies()).find((c) => c.name === "veyra_csrf")!.value;
  const res = await page.request.fetch(`/api/v1${path}`, {
    method,
    data: body,
    headers: { "X-CSRF-Token": csrf },
  });
  expect(res.status(), await res.text()).toBeLessThan(300);
  return ((await res.json()) as { data: T }).data;
}

test("E2E-DSH-001 owner sees sales and billing metrics and the action center, filters by period and drills down", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto("/signup");
  await page.getByLabel("Full name").fill("Pallavi Gowda");
  await page.getByLabel("Work email").fill(`pallavi.${stamp}@example.test`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill("Hampi Ledger Works");
  await page.getByLabel("Country").selectOption("IN");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: /Good to see you/ })).toBeVisible();
  await api(page, "POST", "/tax-registrations", {
    tax_id: "29AABCS4321K1ZA",
    legal_name: "Hampi Ledger Works Pvt Ltd",
    region_code: "29",
    address_line1: "8 Temple Road",
    city: "Hosapete",
    postal_code: "583201",
    is_default: true,
  });
  const company = await api<{ id: string }>(page, "POST", "/companies", {
    name: "Tungabhadra Mills",
    region_code: "29",
  });
  await api(page, "POST", `/companies/${company.id}/addresses`, {
    kind: "billing",
    line1: "2 Dam Road",
    city: "Hosapete",
    region_code: "29",
    postal_code: "583225",
    country: "IN",
    is_default: true,
  });
  const cats = await api<{ id: string; name: string }[]>(page, "GET", "/tax-categories");
  const gst18 = cats.find((c) => c.name === "GST 18%")!.id;
  const pipelines = await api<{ stages: { id: string; name: string }[] }[]>(page, "GET", "/pipelines");
  const proposal = pipelines[0]!.stages.find((s) => s.name === "Proposal")!.id;
  const deal = await api<{ id: string }>(page, "POST", "/deals", {
    name: "Ledger automation",
    company_id: company.id,
    value: "200000",
  });
  await api(page, "POST", `/deals/${deal.id}/move`, { stage_id: proposal }); // 50% → ₹1,00,000 weighted
  const quotation = await api<{ id: string }>(page, "POST", "/quotations", {
    company_id: company.id,
    items: [{ name: "Setup", quantity: "1", unit_price: "10000", tax_category_id: gst18 }],
  });
  await api(page, "POST", `/quotations/${quotation.id}/send`, {});
  const draft = await api<{ id: string }>(page, "POST", "/invoices", {
    company_id: company.id,
    payment_terms_days: 5,
    items: [{ name: "Audit", quantity: "1", unit_price: "5000", tax_category_id: gst18 }],
  });
  const invoice = (
    await api<{ invoice: { id: string; number: string } }>(page, "POST", `/invoices/${draft.id}/issue`, {})
  ).invoice; // ₹5,900.00

  await page.reload();
  const sales = page.getByLabel("Sales metrics");
  const tile = (scope: typeof sales, label: string) =>
    scope.locator("div").filter({ has: page.getByText(label, { exact: true }) });
  await expect(tile(sales, "Open deals")).toContainText("1");
  await expect(tile(sales, "Pipeline value")).toContainText("₹2,00,000.00");
  await expect(tile(sales, "Weighted pipeline")).toContainText("₹1,00,000.00");
  const billing = page.getByLabel("Billing metrics");
  await expect(tile(billing, "Invoices issued")).toContainText("1");
  await expect(tile(billing, "Outstanding today")).toContainText("₹5,900.00");

  await expect(page.getByRole("heading", { name: "Invoices due soon (1)" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Quotations awaiting answer (1)" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Deals without a next step (1)" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Overdue invoices (0)" })).toBeVisible();

  // Last month: nothing was issued then, but outstanding is still as of today.
  await page.getByLabel("Period").selectOption("last_month");
  await expect(tile(billing, "Invoices issued")).toContainText("0");
  await expect(tile(billing, "Outstanding today")).toContainText("₹5,900.00");

  // Drill down from the action center to the invoice.
  await page
    .getByRole("list", { name: "Invoices due soon" })
    .getByRole("link", { name: invoice.number })
    .click();
  await expect(page).toHaveURL(new RegExp(`/invoices/${invoice.id}$`));
});
