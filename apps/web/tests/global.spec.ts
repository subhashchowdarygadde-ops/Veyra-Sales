import { expect, test, type Page } from "@playwright/test";

/**
 * Global foundation in the browser (ADR-0006): the same quote-to-cash screens for a seller in the
 * UK, the UAE and the US. India is covered by platform, crm, sales and billing specs. Expected
 * amounts are worked out by hand in the comments and match apps/api/test/global.test.ts.
 */
const PASSWORD = "correct-horse-battery";
const stamp = Date.now();

async function onboard(page: Page, name: string, business: string, country: string) {
  await page.goto("/signup");
  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Work email").fill(`${name.split(" ")[0]!.toLowerCase()}.${stamp}@example.test`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill(business);
  await page.getByLabel("Country").selectOption(country);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: /Good to see you/ })).toBeVisible();
}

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

/** Fill line 1 of the document builder as a custom line. */
async function customLine(page: Page, name: string, qty: string, rate: string, tax: string) {
  await page.getByLabel("Line 1 name").fill(name);
  await page.getByLabel("Line 1 quantity").fill(qty);
  await page.getByLabel("Line 1 rate").fill(rate);
  await page.getByLabel("Line 1 tax").selectOption({ label: tax });
}

async function issueWithoutEmail(page: Page) {
  await page.getByRole("button", { name: "Issue invoice" }).click();
  const dialog = page.getByRole("dialog", { name: "Issue invoice" });
  await dialog.getByLabel("Email the invoice to the customer").uncheck();
  await dialog.getByRole("button", { name: "Issue invoice" }).click();
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText(/^INV-\d{4}-\d{5}$/);
}

test("E2E-GLB-001 UK seller: onboarding by country, VAT number, customer with a postcode, VAT invoice in pounds paid in full", async ({
  page,
}) => {
  await page.goto("/signup");
  await page.getByLabel("Full name").fill("Oliver Bennett");
  await page.getByLabel("Work email").fill(`oliver.${stamp}@example.test`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill("Thames Tools");
  // The UK pack sets sterling and an April financial year.
  await page.getByLabel("Country").selectOption("GB");
  await expect(page.getByLabel("Currency")).toHaveValue("GBP");
  await expect(page.getByLabel("Financial year starts")).toHaveValue("4");
  await expect(page.getByLabel("Registered for VAT?")).toHaveValue("yes");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("link", { name: "Add your VAT registration" })).toBeVisible();

  // VAT registration number through the UI: a wrong check digit is refused.
  const nav = page.getByRole("complementary", { name: "Main navigation" });
  await nav.getByRole("link", { name: "Tax registrations" }).click();
  await page.getByRole("button", { name: "Add VAT registration number" }).first().click();
  const reg = page.getByRole("dialog", { name: "Add VAT registration number" });
  await reg.getByLabel("VAT registration number").fill("GB000000047");
  await reg.getByLabel("Legal name (as registered)").fill("Thames Tools Ltd");
  await reg.getByLabel("Address", { exact: true }).fill("1 Bankside");
  await reg.getByLabel("City").fill("London");
  await reg.getByLabel("Postcode").fill("SE1 9JA");
  await reg.getByRole("button", { name: "Add registration" }).click();
  await expect(reg.getByRole("alert")).toContainText("VAT registration number");
  await reg.getByLabel("VAT registration number").fill("GB 100 0000 47");
  await reg.getByRole("button", { name: "Add registration" }).click();
  await expect(page.getByRole("cell", { name: /GB100000047/ })).toBeVisible();

  // A customer through the UI: UK address fields, no Indian state list.
  await nav.getByRole("link", { name: "Companies" }).click();
  await page.getByRole("button", { name: "New company" }).first().click();
  const co = page.getByRole("dialog", { name: "New company" });
  await co.getByLabel("Company name").fill("Camden Hardware Ltd");
  await expect(co.getByLabel("Country")).toHaveValue("GB");
  await expect(co.getByLabel("State")).toHaveCount(0); // no Indian state list for a UK customer
  await co.getByRole("button", { name: "Create company" }).click();
  await expect(page.getByRole("heading", { name: "Camden Hardware Ltd" })).toBeVisible();
  const companyId = page.url().split("/").pop()!;

  // Invoice: 1 × £100.00 at 20% = £20.00 VAT; total £120.00. No rounding to whole pounds.
  await page.goto(`/invoices/new?company_id=${companyId}`);
  await customLine(page, "Cordless drill", "1", "100", "Standard 20%");
  await expect(page.getByLabel("Totals").getByText("VAT @ 20%")).toBeVisible();
  await expect(page.getByTestId("grand-total")).toHaveText("£120.00");
  await expect(page.getByLabel("Place of supply")).toBeVisible();
  await page.getByRole("button", { name: "Create draft invoice" }).click();
  await expect(page.getByRole("heading", { name: "Draft invoice" })).toBeVisible();
  await issueWithoutEmail(page);
  await expect(page.getByTestId("balance-due")).toHaveText("£120.00");

  // Payment in pounds with the UK transfer methods.
  await page.getByRole("button", { name: "Record payment" }).click();
  const pay = page.getByRole("dialog", { name: "Record payment" });
  await expect(pay.getByLabel("Currency")).toHaveValue("GBP");
  await expect(pay.getByLabel("Amount received (GBP)")).toHaveValue("120.00");
  await expect(
    pay.getByLabel("Method").getByRole("option", { name: "Bank transfer (Faster Payments / BACS)" }),
  ).toHaveCount(1);
  await expect(pay.getByLabel("Method").getByRole("option", { name: "UPI" })).toHaveCount(0);
  await pay.getByRole("button", { name: "Record payment" }).click();
  await expect(page.getByTestId("balance-due")).toHaveText("£0.00");
  await expect(page.getByText("Paid", { exact: true })).toBeVisible();
});

test("E2E-GLB-002 UAE seller: a US dollar invoice needs the AED rate; receivables stay in dollars", async ({
  page,
}) => {
  await onboard(page, "Layla Haddad", "Falcon Trading", "AE");
  await api(page, "POST", "/tax-registrations", {
    tax_id: "100123456700003",
    region_code: "DU",
    legal_name: "Falcon Trading LLC",
    address_line1: "Office 1203, Tower A, Business Bay",
    city: "Dubai",
  });
  const customer = await api<{ id: string }>(page, "POST", "/companies", {
    name: "Gulf Retail LLC",
    country: "AE",
    region_code: "SH",
    tax_status: "registered",
    tax_id: "100987654300003",
  });

  await page.goto(`/invoices/new?company_id=${customer.id}`);
  await page.getByLabel("Currency").selectOption("USD");
  // 1 × $1,000.00 at 5% = $50.00 VAT; total $1,050.00.
  await customLine(page, "Consulting", "1", "1000", "VAT 5%");
  const rate = page.getByLabel("Exchange rate (AED per 1 USD)");
  await expect(rate).toBeVisible();
  await expect(page.getByText("Required: tax must also be stated in AED")).toBeVisible();
  await rate.fill("3.6725");
  await expect(page.getByTestId("grand-total")).toHaveText("$1,050.00");
  await page.getByRole("button", { name: "Create draft invoice" }).click();
  await expect(page.getByRole("heading", { name: "Draft invoice" })).toBeVisible();
  await expect(page.getByText("1 USD = 3.6725 AED")).toBeVisible();
  await expect(page.getByText("TRN 100987654300003")).toBeVisible();
  await issueWithoutEmail(page);

  // Receivables show the dollar balance as dollars; nothing is converted to dirhams.
  const nav = page.getByRole("complementary", { name: "Main navigation" });
  await nav.getByRole("link", { name: "Receivables" }).click();
  await expect(page.getByTestId("total-outstanding")).toHaveText("$1,050.00");
  await expect(page.getByRole("table", { name: "Ageing by customer" }).getByText("Total USD")).toBeVisible();
});

test("E2E-GLB-003 US seller: jurisdiction sales tax rate set up in the UI and charged by component", async ({
  page,
}) => {
  await onboard(page, "Grace Miller", "Golden Gate Widgets", "US");
  const nav = page.getByRole("complementary", { name: "Main navigation" });
  await nav.getByRole("link", { name: "Tax categories" }).click();
  await expect(page.getByRole("cell", { name: /^Taxable/ }).first()).toBeVisible();
  await page.getByRole("button", { name: "Add rate" }).click();
  const dialog = page.getByRole("dialog", { name: "Add sales tax rate" });
  await dialog.getByLabel("Name").fill("San Francisco, CA");
  await dialog.getByLabel("State", { exact: true }).selectOption("CA");
  await dialog.getByLabel("State rate (%)").fill("6");
  await dialog.getByLabel("County rate (%)").fill("0.25");
  await dialog.getByLabel("District rate (%)").fill("2.375");
  await dialog.getByLabel("Use as the default rate on new documents").check();
  await dialog.getByRole("button", { name: "Save rate" }).click();
  const rates = page.getByRole("table", { name: "Sales tax rates" });
  await expect(rates.getByText("8.625%")).toBeVisible();

  const customer = await api<{ id: string }>(page, "POST", "/companies", {
    name: "Mission Hardware Inc",
    country: "US",
    region_code: "CA",
  });
  // 2 × $49.99 = $99.98. STATE 6% = 6.00; COUNTY 0.25% = 0.25; DISTRICT 2.375% = 2.37. Total $108.60.
  await page.goto(`/invoices/new?company_id=${customer.id}`);
  await customLine(page, "Widget", "2", "49.99", "Taxable");
  const totals = page.getByLabel("Totals");
  await expect(totals.getByText("STATE @ 6%")).toBeVisible();
  await expect(totals.getByText("DISTRICT @ 2.375%")).toBeVisible();
  await expect(page.getByTestId("grand-total")).toHaveText("$108.60");
  await expect(page.getByLabel("Sales tax rate")).toBeVisible();
  await page.getByRole("button", { name: "Create draft invoice" }).click();
  await expect(page.getByRole("heading", { name: "Draft invoice" })).toBeVisible();
  await issueWithoutEmail(page);
  await expect(page.getByTestId("balance-due")).toHaveText("$108.60");
});
