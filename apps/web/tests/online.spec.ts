import { expect, test, type Page } from "@playwright/test";

/**
 * E2E-PAY-001: online payment in the browser. The seller connects Stripe (a local stand-in for the
 * Stripe API and hosted checkout, apps/api/test/support), the customer opens the invoice link, pays
 * on the hosted page and comes back; the invoice shows paid only once the signed webhook arrived and
 * the API read the payment back from the gateway.
 */
const PASSWORD = "correct-horse-battery";
const stamp = Date.now();
const STANDIN = "http://127.0.0.1:4200";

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

test("E2E-PAY-001 seller connects Stripe; customer pays an invoice online; a declined card and a cancelled checkout settle nothing", async ({
  page,
  browser,
}) => {
  await page.goto("/signup");
  await page.getByLabel("Full name").fill("Kiran Shetty");
  await page.getByLabel("Work email").fill(`kiran.${stamp}@example.test`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill("Shetty Cloud Services");
  await page.getByLabel("Country").selectOption("IN");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: /Good to see you/ })).toBeVisible();
  await api(page, "POST", "/tax-registrations", {
    tax_id: "29AABCS4321K1ZA",
    legal_name: "Shetty Cloud Services Pvt Ltd",
    address_line1: "12 Brigade Road",
    city: "Bengaluru",
    postal_code: "560025",
    is_default: true,
  });

  // Connect Stripe through the UI: a bad key first, then a test key and the webhook signing secret.
  const nav = page.getByRole("complementary", { name: "Main navigation" });
  await nav.getByRole("link", { name: "Payment gateways" }).click();
  await expect(page.getByRole("heading", { name: "Online payments" })).toBeVisible();
  await page.getByLabel("Secret or restricted key").fill("pk_test_this_is_not_secret");
  await page.getByRole("button", { name: "Connect Stripe" }).click();
  await expect(page.getByText("This does not look like a Stripe secret or restricted key")).toBeVisible();
  const secretKey = `sk_test_e2e${stamp}`;
  const webhookSecret = `whsec_e2e${stamp}`;
  await page.getByLabel("Secret or restricted key").fill(secretKey);
  await page.getByRole("region", { name: "Connect Stripe" }).getByLabel("Webhook secret").fill(webhookSecret);
  await page.getByRole("button", { name: "Connect Stripe" }).click();
  await expect(page.getByText("Stripe connected (test mode).")).toBeVisible();
  const account = page.getByRole("region", { name: "Stripe account" });
  await expect(account.getByText("Taking payments")).toBeVisible();
  await expect(account.getByText("Test mode")).toBeVisible();
  await expect(account.getByText(`sk_test_…${secretKey.slice(-4)}`)).toBeVisible();
  const webhookUrl = await page.getByLabel("Webhook endpoint URL").inputValue();
  expect(webhookUrl).toMatch(/^http:\/\/localhost:4100\/api\/v1\/webhooks\/stripe\/[A-Za-z0-9_-]{43}$/);
  // Like adding the endpoint in the Stripe dashboard: the stand-in now signs and delivers events there.
  const reg = await page.request.post(`${STANDIN}/_control/webhooks`, {
    data: { url: webhookUrl, secret: webhookSecret },
  });
  expect(reg.ok()).toBe(true);

  // An issued invoice: 25,000 + 18% GST = 29,500.00, and its customer link.
  const taxes = await api<{ id: string; name: string }[]>(page, "GET", "/tax-categories");
  const company = await api<{ id: string }>(page, "POST", "/companies", {
    name: "Sahyadri Foods",
    region_code: "29",
  });
  await api(page, "POST", `/companies/${company.id}/addresses`, {
    kind: "billing",
    line1: "3 Lalbagh Road",
    city: "Bengaluru",
    region_code: "29",
    postal_code: "560027",
    country: "IN",
    is_default: true,
  });
  await api(page, "POST", "/contacts", {
    company_id: company.id,
    first_name: "Nisha",
    email: `nisha.${stamp}@sahyadri.example`,
    is_primary: true,
  });
  const draft = await api<{ id: string }>(page, "POST", "/invoices", {
    company_id: company.id,
    items: [
      {
        name: "Cloud migration",
        quantity: "1",
        unit_price: "25000",
        tax_category_id: taxes.find((t) => t.name === "GST 18%")!.id,
      },
    ],
  });
  await api(page, "POST", `/invoices/${draft.id}/issue`, {});
  const { share_url } = await api<{ share_url: string }>(
    page,
    "POST",
    `/invoices/${draft.id}/share-link`,
    {},
  );
  const link = new URL(share_url).pathname;

  // The customer: a declined card, then back to the merchant, then a successful payment.
  const customer = await browser.newContext();
  const cp = await customer.newPage();
  await cp.goto(link);
  await expect(cp.getByTestId("public-balance")).toHaveText("Balance due: ₹29,500.00");
  await expect(cp.getByText("Test mode: no real money is charged.")).toBeVisible();
  await cp.getByRole("button", { name: "Pay ₹29,500.00 now" }).click();
  await expect(cp.getByRole("heading", { name: "Test checkout (stand-in, not Stripe)" })).toBeVisible();
  await expect(cp.getByTestId("amount")).toHaveText("29500.00 INR");
  await cp.getByRole("button", { name: "Use a card that is declined" }).click();
  await cp.getByRole("button", { name: "Back to the merchant" }).click();
  await expect(cp.getByText("Payment cancelled. Nothing was charged.")).toBeVisible();
  await expect(cp.getByTestId("public-balance")).toHaveText("Balance due: ₹29,500.00");

  await cp.getByRole("button", { name: "Pay ₹29,500.00 now" }).click();
  await cp.getByRole("button", { name: "Pay", exact: true }).click();
  await expect(cp.getByText("Payment received. Thank you.")).toBeVisible();
  await expect(cp.getByText("This invoice is paid in full. Thank you.")).toBeVisible();
  await expect(
    cp.getByRole("table", { name: "Payments received" }).getByText("Payment by Online payment"),
  ).toBeVisible();
  await customer.close();

  // The seller sees the receipt, the online payment record and the gateway reference.
  await page.goto(`/invoices/${draft.id}`);
  await expect(page.getByText("Paid", { exact: true }).first()).toBeVisible();
  const online = page.getByRole("list", { name: "Online payments for this invoice" });
  await expect(online.getByText("Paid")).toBeVisible();
  await expect(online.getByText(/receipt RCT\/26-27\/\d{5}/)).toBeVisible();
  await nav.getByRole("link", { name: "Online payments" }).click();
  const row = page
    .getByRole("table", { name: "Online payments" })
    .getByRole("row")
    .filter({ hasText: "Sahyadri Foods" });
  await expect(row.getByText("Paid")).toBeVisible();
  await expect(row.getByText(/^pi_/)).toBeVisible();
  await nav.getByRole("link", { name: "Payments", exact: true }).click();
  const pay = page
    .getByRole("table", { name: "Payments" })
    .getByRole("row")
    .filter({ hasText: "Sahyadri Foods" });
  await expect(pay.getByText("₹29,500.00")).toBeVisible();
  await pay.getByRole("link").first().click();
  await expect(page.getByText("Online payment (Stripe)")).toBeVisible();
});
