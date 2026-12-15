import { expect, test, type Page } from "@playwright/test";

const PASSWORD = "correct-horse-battery";
const stamp = Date.now();

async function onboard(page: Page, name: string, business: string) {
  await page.goto("/signup");
  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Work email").fill(`${name.split(" ")[0]!.toLowerCase()}.${stamp}@example.test`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill(business);
  await page.getByLabel("Country").selectOption("IN");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: /Good to see you/ })).toBeVisible();
}

/** Set-up calls through the API with the browser's session (and its CSRF cookie). */
async function api<T>(
  page: Page,
  method: "GET" | "POST" | "PATCH",
  path: string,
  body?: unknown,
): Promise<T> {
  const csrf = (await page.context().cookies()).find((c) => c.name === "veyra_csrf")!.value;
  const res = await page.request.fetch(`/api/v1${path}`, {
    method,
    data: body,
    headers: { "X-CSRF-Token": csrf },
  });
  expect(res.status(), await res.text()).toBeLessThan(300);
  return ((await res.json()) as { data: T }).data;
}

// Dates are counted in the organization's time zone (India), as the API does, so the test
// holds whatever the container clock's zone is.
const isoDaysAgo = (days: number) =>
  new Date(Date.now() - days * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

test("E2E-006 scenarios 3 to 6 in the browser: order -> invoice -> issue -> part payment -> credit note -> paid; overdue; customer link", async ({
  page,
  browser,
}) => {
  await onboard(page, "Meera Iyer", "Iyer Systems");
  await api(page, "POST", "/tax-registrations", {
    tax_id: "29AABCS4321K1ZA",
    legal_name: "Iyer Systems Pvt Ltd",
    address_line1: "12 Brigade Road",
    city: "Bengaluru",
    postal_code: "560025",
    is_default: true,
  });
  const nav = page.getByRole("complementary", { name: "Main navigation" });

  // Billing settings through the UI: payment instructions appear on invoices and the customer link.
  await nav.getByRole("link", { name: "Billing settings" }).click();
  await page
    .getByLabel("How to pay")
    .fill("NEFT to Iyer Systems Pvt Ltd, A/c 001122334455, IFSC HDFC0000123");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Settings saved.")).toBeVisible();

  // Customer (unregistered, so Rule 46 needs an address above ₹50,000), product, accepted quotation, order.
  const taxes = await api<{ id: string; name: string }[]>(page, "GET", "/tax-categories");
  const product = await api<{ id: string }>(page, "POST", "/products", {
    type: "service",
    name: "Data platform setup",
    item_code: "998313",
    unit: "NOS",
    selling_price: "40000",
    tax_category_id: taxes.find((t) => t.name === "GST 18%")!.id,
  });
  const company = await api<{ id: string }>(page, "POST", "/companies", {
    name: "Ganga Traders",
    region_code: "29",
  });
  await api(page, "POST", `/companies/${company.id}/addresses`, {
    kind: "billing",
    line1: "7 Avenue Road",
    city: "Bengaluru",
    region_code: "29",
    postal_code: "560002",
    country: "IN",
    is_default: true,
  });
  await api(page, "POST", "/contacts", {
    company_id: company.id,
    first_name: "Ravi",
    email: `ravi.${stamp}@ganga.example`,
    is_primary: true,
  });

  // Scenario 5 set-up: an older invoice, issued 60 days ago with 30-day terms, so it is now overdue.
  const old = await api<{ id: string }>(page, "POST", "/invoices", {
    company_id: company.id,
    issue_date: isoDaysAgo(60),
    items: [{ product_id: product.id, quantity: "0.25" }],
  });
  await api(page, "POST", `/invoices/${old.id}/issue`, { issue_date: isoDaysAgo(60) });

  const q = await api<{ id: string }>(page, "POST", "/quotations", {
    company_id: company.id,
    items: [{ product_id: product.id, quantity: "2" }],
  });
  await api(page, "POST", `/quotations/${q.id}/send`, {});
  await api(page, "POST", `/quotations/${q.id}/accept`, { accepted_by_name: "Ravi" });
  const so = await api<{ id: string }>(page, "POST", `/quotations/${q.id}/sales-order`, {
    customer_po_number: "PO-9001",
  });

  // Scenario 3: invoice from the sales order, then issue it (email to the contact).
  await page.goto(`/sales-orders/${so.id}`);
  await expect(page.getByText("Not invoiced yet")).toBeVisible();
  await page.getByRole("button", { name: "Create invoice" }).click();
  await expect(page.getByRole("heading", { name: "Draft invoice" })).toBeVisible();
  await expect(page.getByTestId("grand-total")).toHaveText("₹94,400.00");
  await page.getByRole("button", { name: "Issue invoice" }).click();
  const issue = page.getByRole("dialog", { name: "Issue invoice" });
  await issue.getByLabel("To", { exact: true }).fill(`ravi.${stamp}@ganga.example`);
  await issue.getByRole("button", { name: "Issue invoice" }).click();
  await expect(
    page.getByText(/^Issued as INV\/\d{2}-\d{2}\/\d{5}\. The email to .* is queued\.$/),
  ).toBeVisible();
  // The page reloads the issued invoice after the notice appears; wait for the number in the heading.
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText(/^INV\/\d{2}-\d{2}\/\d{5}$/);
  const number = (await heading.textContent())!;
  await expect(page.getByText("Unpaid", { exact: true })).toBeVisible();
  await expect(page.getByTestId("balance-due")).toHaveText("₹94,400.00");
  await expect(page.getByRole("list", { name: "Invoice history" }).getByText("Emailed")).toBeVisible();
  const invoiceUrl = page.url();

  // Scenario 4: part payment by bank transfer, allocated to this invoice.
  await page.getByRole("button", { name: "Record payment" }).click();
  const pay = page.getByRole("dialog", { name: "Record payment" });
  await expect(pay.getByLabel("Amount received (INR)")).toHaveValue("94400.00");
  await pay.getByLabel("Amount received (INR)").fill("50000");
  await pay.getByLabel(`Apply to ${number}`).fill("50000");
  await pay.getByLabel("Reference").fill("UTR778899");
  await expect(pay.getByTestId("payment-remaining")).toHaveText("The whole amount is allocated.");
  await pay.getByRole("button", { name: "Record payment" }).click();
  await expect(page.getByText(/^Payment RCT\/\d{2}-\d{2}\/00001 of ₹50,000\.00 recorded\.$/)).toBeVisible();
  await expect(page.getByTestId("balance-due")).toHaveText("₹44,400.00");
  await expect(page.getByText("Partly paid", { exact: true })).toBeVisible();

  // Scenario 6: a credit note for ₹10,000 of the taxable value (₹11,800 with GST).
  await page.getByRole("button", { name: "Credit note" }).click();
  const cnd = page.getByRole("dialog", { name: `Credit note against ${number}` });
  await cnd.getByLabel("Credit line 1").fill("10000");
  await cnd.getByRole("button", { name: "Create draft credit note" }).click();
  await expect(page.getByRole("heading", { name: "Draft credit note" })).toBeVisible();
  await expect(page.getByTestId("grand-total")).toHaveText("₹11,800.00");
  await page.getByRole("button", { name: "Issue credit note" }).click();
  await page
    .getByRole("dialog", { name: "Issue credit note" })
    .getByRole("button", { name: "Issue credit note" })
    .click();
  await expect(page.getByText(/^Issued as CN\/\d{2}-\d{2}\/00001\.$/)).toBeVisible();
  await page.goto(invoiceUrl);
  await expect(page.getByTestId("balance-due")).toHaveText("₹32,600.00");

  // The rest is paid: the invoice becomes Paid.
  await page.getByRole("button", { name: "Record payment" }).click();
  await expect(pay.getByLabel("Amount received (INR)")).toHaveValue("32600.00");
  await pay.getByRole("button", { name: "Record payment" }).click();
  await expect(page.getByTestId("balance-due")).toHaveText("₹0.00");
  await expect(page.getByText("Paid", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Record payment" })).toHaveCount(0);

  // Customer link: the customer sees it paid, with payments and the credit note, without signing in.
  await page.getByRole("button", { name: "Create link" }).click();
  const link = await page.getByLabel("Customer link URL").inputValue();
  expect(link).toMatch(/\/i\/[A-Za-z0-9_-]{40,}$/);
  const customer = await browser.newContext();
  const cp = await customer.newPage();
  await cp.goto(link);
  await expect(cp.getByText("Invoice from Iyer Systems")).toBeVisible();
  await expect(cp.getByText("This invoice is paid in full. Thank you.")).toBeVisible();
  await expect(
    cp.getByRole("table", { name: "Payments received" }).getByText(/^Credit note CN\//),
  ).toBeVisible();
  const pdf = await cp.request.get(`${link.replace("/i/", "/api/v1/public/invoices/")}/pdf`);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  await customer.close();

  // Scenario 5: the older invoice shows as overdue in the list and in receivables ageing.
  await nav.getByRole("link", { name: "Invoices" }).click();
  await page.getByRole("button", { name: "Overdue" }).click();
  const overdueRow = page.getByRole("row").filter({ hasText: "Ganga Traders" });
  await expect(overdueRow).toHaveCount(1);
  await expect(overdueRow.getByText("30 days overdue")).toBeVisible();
  await nav.getByRole("link", { name: "Receivables" }).click();
  await expect(page.getByTestId("total-outstanding")).toHaveText("₹11,800.00");
  const ageingRow = page
    .getByRole("table", { name: "Ageing by customer" })
    .getByRole("row")
    .filter({ hasText: "Ganga Traders" });
  await expect(ageingRow.getByRole("cell").nth(2)).toHaveText("₹11,800.00"); // 1–30 days column

  // Statement: closing balance equals what is still owed.
  await ageingRow.getByRole("link", { name: "Ganga Traders" }).click();
  await page.getByLabel("From").fill(isoDaysAgo(90));
  await expect(page.getByTestId("closing-balance")).toHaveText("₹11,800.00");
  await expect(page.getByRole("table", { name: "Statement" }).getByText(/^Payment received/)).toHaveCount(2);

  // Customer 360 shows the billing figures.
  await page.goto(`/companies/${company.id}`);
  await expect(page.getByTestId("customer-outstanding")).toHaveText("₹11,800.00");
  await expect(page.getByRole("region", { name: "Invoices" }).getByText(number)).toBeVisible();
});
