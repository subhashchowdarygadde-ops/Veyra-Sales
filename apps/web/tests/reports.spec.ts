import { expect, test, type Page } from "@playwright/test";

/**
 * E2E-RPT-001: reports in the browser. An owner opens the report catalogue, runs the invoice
 * register and the customer revenue report on records created through the API, checks the totals,
 * filters, drills down to an invoice and downloads the CSV.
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

test("E2E-RPT-001 owner runs reports with totals per currency, filters, drill-down and CSV export", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto("/signup");
  await page.getByLabel("Full name").fill("Nikhil Shetty");
  await page.getByLabel("Work email").fill(`nikhil.${stamp}@example.test`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill("Sahyadri Metrics");
  await page.getByLabel("Country").selectOption("IN");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: /Good to see you/ })).toBeVisible();
  await api(page, "POST", "/tax-registrations", {
    tax_id: "29AABCS4321K1ZA",
    legal_name: "Sahyadri Metrics Pvt Ltd",
    region_code: "29",
    address_line1: "4 Lalbagh Road",
    city: "Bengaluru",
    postal_code: "560027",
    is_default: true,
  });
  const company = await api<{ id: string }>(page, "POST", "/companies", {
    name: "Agumbe Rainworks",
    region_code: "29",
  });
  await api(page, "POST", `/companies/${company.id}/addresses`, {
    kind: "billing",
    line1: "1 Ghat Road",
    city: "Shivamogga",
    region_code: "29",
    postal_code: "577201",
    country: "IN",
    is_default: true,
  });
  const cats = await api<{ id: string; name: string }[]>(page, "GET", "/tax-categories");
  const gst18 = cats.find((c) => c.name === "GST 18%")!.id;
  const issue = async (price: string) => {
    const draft = await api<{ id: string }>(page, "POST", "/invoices", {
      company_id: company.id,
      payment_terms_days: 30,
      items: [{ name: "Rainfall analytics", quantity: "1", unit_price: price, tax_category_id: gst18 }],
    });
    return (
      await api<{ invoice: { id: string; number: string } }>(page, "POST", `/invoices/${draft.id}/issue`, {})
    ).invoice;
  };
  const first = await issue("10000"); // 11,800.00
  await issue("5000"); // 5,900.00
  await api(page, "POST", "/payments", {
    company_id: company.id,
    amount: "11800",
    method: "bank_transfer",
    allocations: [{ invoice_id: first.id, amount: "11800" }],
  });

  // Catalogue from the sidebar.
  await page.getByRole("navigation").getByRole("link", { name: "Reports", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Reports", exact: true })).toBeVisible();
  await expect(page.getByTestId("report-ageing")).toBeVisible();
  await page.getByRole("link", { name: "Invoice register" }).click();
  await expect(page.getByRole("heading", { name: "Invoice register" })).toBeVisible();
  const table = page.getByRole("table", { name: "Invoice register" });
  await expect(table.getByRole("row")).toHaveCount(4); // header, 2 invoices, total
  // 11,800 + 5,900 = 17,700 invoiced; 11,800 paid; 5,900 due.
  const total = page.getByTestId("report-total");
  await expect(total).toContainText("₹17,700.00");
  await expect(total).toContainText("₹5,900.00");

  // Filter to paid invoices: only the first one.
  await page.getByLabel("Status").selectOption("paid");
  await expect(table.getByRole("row")).toHaveCount(3);
  await expect(total).toContainText("₹11,800.00");

  // CSV export of what is on screen.
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Export CSV" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^invoice-register-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/);

  // Drill down to the invoice.
  await table.getByRole("link", { name: first.number }).click();
  await expect(page).toHaveURL(new RegExp(`/invoices/${first.id}$`));

  // Customer revenue: net revenue before tax 15,000.00; collected 11,800.00.
  await page.goto("/reports/customer_revenue");
  const rev = page.getByRole("table", { name: "Customer revenue report" });
  await expect(rev.getByRole("link", { name: "Agumbe Rainworks" })).toBeVisible();
  await expect(rev.getByRole("row").nth(1)).toContainText("₹15,000.00");
  await expect(rev.getByRole("row").nth(1)).toContainText("₹11,800.00");
});
