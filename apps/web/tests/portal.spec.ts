import { expect, test, type Page } from "@playwright/test";
import pg from "pg";

/**
 * E2E-PRT-001: the customer portal in the browser. The seller gives a customer contact access from
 * the customer's page; the contact opens the emailed link (read from the email queue, as it would
 * arrive), sees what is owed, opens an invoice and starts paying online, accepts a quotation, finds
 * the payment receipt and the statement, updates their phone number and signs out.
 */
const PASSWORD = "correct-horse-battery";
const stamp = Date.now();
const OWNER_DB = process.env.E2E_DATABASE_OWNER_URL ?? "postgres://postgres@localhost:5432/veyra_sales_e2e";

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

/** The portal link in the latest email to `address` (superuser read of the outgoing email queue). */
async function portalLink(address: string) {
  const c = new pg.Client({ connectionString: OWNER_DB });
  await c.connect();
  try {
    const { rows } = await c.query<{ body_text: string }>(
      `SELECT body_text FROM email_messages WHERE related_type = 'portal_access' AND $1 = ANY(to_addresses)
        ORDER BY created_at DESC LIMIT 1`,
      [address],
    );
    const m = rows[0]?.body_text.match(/https?:\/\/\S+\/portal\/s\/[\w-]+/);
    expect(m, "portal email").toBeTruthy();
    return m![0];
  } finally {
    await c.end();
  }
}

test("E2E-PRT-001 seller gives portal access; the customer signs in by link, pays, accepts, downloads and updates details", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  await page.goto("/signup");
  await page.getByLabel("Full name").fill("Kavya Hegde");
  await page.getByLabel("Work email").fill(`kavya.${stamp}@example.test`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill("Malnad Insights");
  await page.getByLabel("Country").selectOption("IN");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: /Good to see you/ })).toBeVisible();
  await api(page, "POST", "/tax-registrations", {
    tax_id: "29AABCK1234K1ZK",
    legal_name: "Malnad Insights Pvt Ltd",
    region_code: "29",
    address_line1: "9 Infantry Road",
    city: "Bengaluru",
    postal_code: "560001",
    is_default: true,
  });
  const company = await api<{ id: string }>(page, "POST", "/companies", {
    name: "Malnad Coffee Estates",
    region_code: "29",
  });
  await api(page, "POST", `/companies/${company.id}/addresses`, {
    kind: "billing",
    line1: "3 Estate Road",
    city: "Chikkamagaluru",
    region_code: "29",
    postal_code: "577101",
    country: "IN",
    is_default: true,
  });
  const email = `asha.${stamp}@malnad.test`;
  await api(page, "POST", "/contacts", {
    first_name: "Asha",
    last_name: "Rao",
    email,
    company_id: company.id,
  });
  const cats = await api<{ id: string; name: string }[]>(page, "GET", "/tax-categories");
  const gst18 = cats.find((c) => c.name === "GST 18%")!.id;
  const draft = await api<{ id: string }>(page, "POST", "/invoices", {
    company_id: company.id,
    payment_terms_days: 15,
    items: [{ name: "Yield analytics", quantity: "1", unit_price: "10000", tax_category_id: gst18 }],
  });
  const issued = await api<{ invoice: { id: string; number: string } }>(
    page,
    "POST",
    `/invoices/${draft.id}/issue`,
    {},
  ); // 11,800.00
  await api(page, "POST", "/payments", {
    company_id: company.id,
    amount: "5000",
    method: "bank_transfer",
    reference: "NEFT-2207",
    allocations: [{ invoice_id: issued.invoice.id, amount: "5000" }],
  });
  const quotation = await api<{ id: string; number: string }>(page, "POST", "/quotations", {
    company_id: company.id,
    items: [{ name: "Soil sensors", quantity: "2", unit_price: "25000", tax_category_id: gst18 }],
  });
  await api(page, "POST", `/quotations/${quotation.id}/send`, {});

  // The seller gives access from the customer's page.
  await page.goto(`/companies/${company.id}`);
  const portalPanel = page.getByRole("region", { name: "Customer portal" });
  await expect(portalPanel.getByText("No access")).toBeVisible();
  await portalPanel.getByRole("button", { name: "Give portal access to Asha Rao" }).click();
  await expect(portalPanel.getByText(`Invitation emailed to ${email}.`)).toBeVisible();
  await expect(portalPanel.getByText("Has access")).toBeVisible();

  // The customer, in a separate browser with no staff session, follows the link.
  const link = await portalLink(email);
  const ctx = await browser.newContext();
  const cp = await ctx.newPage();
  await cp.goto(link.replace(/^https?:\/\/[^/]+/, "http://localhost:3100"));
  await cp.getByRole("button", { name: "Continue to the portal" }).click();
  await expect(cp.getByRole("heading", { name: "Hello, Asha" })).toBeVisible();
  await expect(cp.getByText("Customer portal · Malnad Coffee Estates")).toBeVisible();
  await expect(cp.getByTestId("outstanding-INR")).toHaveText("₹6,800.00");

  // Invoice: balance, PDF, and paying online goes to the secure pay page for this invoice.
  const portalNav = cp.getByRole("navigation", { name: "Portal" });
  await portalNav.getByRole("link", { name: "Invoices" }).click();
  await cp.getByRole("link", { name: issued.invoice.number }).click();
  await expect(cp.getByTestId("portal-balance")).toHaveText("Balance due: ₹6,800.00");
  const pdf = await cp.request.get(`/api/v1/portal/invoices/${issued.invoice.id}/pdf`);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  await cp.getByRole("button", { name: "Pay online" }).click();
  await cp.waitForURL(/\/i\/[\w-]{40,}$/);
  await expect(cp.getByTestId("public-balance")).toHaveText("Balance due: ₹6,800.00");

  // Quotation: accepted in the customer's own name.
  await cp.goto("/portal/quotations");
  await cp.getByRole("link", { name: quotation.number }).click();
  await cp.getByRole("button", { name: "Accept quotation" }).click();
  await cp.getByLabel("Note (optional)").fill("Please deliver before the monsoon");
  await cp.getByRole("button", { name: "Confirm acceptance" }).click();
  await expect(cp.getByText(/Accepted by Asha Rao on/)).toBeVisible();

  // Payments with a receipt, and the statement: 11,800.00 - 5,000.00 = 6,800.00.
  await portalNav.getByRole("link", { name: "Payments and receipts" }).click();
  const payments = cp.getByRole("table", { name: "Payments" });
  await expect(payments.getByText("NEFT-2207")).toBeVisible();
  const receiptHref = await payments.getByRole("link", { name: "Receipt" }).getAttribute("href");
  const receipt = await cp.request.get(receiptHref!);
  expect(receipt.headers()["content-type"]).toBe("application/pdf");
  await portalNav.getByRole("link", { name: "Statement" }).click();
  await expect(cp.getByTestId("closing-balance")).toHaveText("₹6,800.00");

  // My details.
  await portalNav.getByRole("link", { name: "My details" }).click();
  await cp.getByLabel("Phone").fill("98450 12345");
  await cp.getByLabel("Job title").fill("Estate manager");
  await cp.getByRole("button", { name: "Save" }).click();
  await expect(cp.getByText(/^Saved\./)).toBeVisible();
  await expect(cp.getByLabel("Phone")).toHaveValue("98450 12345");

  // Sign out: the portal sends the customer back to sign-in.
  await cp.getByRole("button", { name: "Sign out" }).click();
  await cp.waitForURL(/\/portal\/sign-in$/);
  await cp.goto("/portal");
  await cp.waitForURL(/\/portal\/sign-in\?ended=1$/);
  await expect(cp.getByText("Your portal session has ended. Sign in again.")).toBeVisible();
  await ctx.close();

  // The seller sees the acceptance and the new phone number.
  await page.goto(`/quotations/${quotation.id}`);
  await expect(page.getByText(/Asha Rao/).first()).toBeVisible();
  const contacts = await api<{ phone: string; job_title: string }[]>(
    page,
    "GET",
    `/contacts?company_id=${company.id}`,
  );
  expect(contacts[0]).toMatchObject({ phone: "+919845012345", job_title: "Estate manager" });
});
