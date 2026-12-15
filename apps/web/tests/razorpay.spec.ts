import { expect, test, type Page } from "@playwright/test";

/**
 * E2E-PAY-002: online payment through Razorpay in the browser. The seller connects Razorpay with a
 * key id, key secret and webhook secret (a local stand-in for the Razorpay API and hosted payment
 * link page, apps/api/test/support); the customer pays an INR invoice and comes back; the invoice
 * shows paid once the signed webhook arrived and the API read the payment link back.
 */
const PASSWORD = "correct-horse-battery";
const stamp = Date.now();
const STANDIN = "http://127.0.0.1:4201";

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

test("E2E-PAY-002 seller connects Razorpay; customer pays an INR invoice through a payment link", async ({
  page,
  browser,
}) => {
  await page.goto("/signup");
  await page.getByLabel("Full name").fill("Meera Hegde");
  await page.getByLabel("Work email").fill(`meera.${stamp}@example.test`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill("Hegde Analytics");
  await page.getByLabel("Country").selectOption("IN");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: /Good to see you/ })).toBeVisible();
  await api(page, "POST", "/tax-registrations", {
    tax_id: "29AABCH5678K1ZZ",
    legal_name: "Hegde Analytics Pvt Ltd",
    region_code: "29",
    address_line1: "9 Infantry Road",
    city: "Bengaluru",
    postal_code: "560001",
    is_default: true,
  });

  // Like generating API keys in the Razorpay dashboard.
  const keyId = `rzp_test_E2E${String(stamp).slice(-10)}`;
  const keySecret = `E2Esecret${stamp}abcdef`;
  const webhookSecret = `hook${stamp}`;
  expect((await page.request.post(`${STANDIN}/_control/webhooks`, { data: { keyId, keySecret } })).ok()).toBe(
    true,
  );

  const nav = page.getByRole("complementary", { name: "Main navigation" });
  await nav.getByRole("link", { name: "Payment gateways" }).click();
  const connect = page.getByRole("region", { name: "Connect Razorpay" });
  await connect.getByLabel("Key id").fill(keyId);
  await connect.getByLabel("Key secret").fill(`${keySecret}x`);
  await connect.getByLabel("Webhook secret").fill(webhookSecret);
  await connect.getByRole("button", { name: "Connect Razorpay" }).click();
  await expect(connect.getByText("Razorpay rejected the key id or key secret")).toBeVisible();
  await connect.getByLabel("Key secret").fill(keySecret);
  await connect.getByRole("button", { name: "Connect Razorpay" }).click();
  await expect(page.getByText("Razorpay connected (test mode).")).toBeVisible();
  const account = page.getByRole("region", { name: "Razorpay account" });
  await expect(account.getByText("Taking payments")).toBeVisible();
  await expect(account.getByText(keyId)).toBeVisible();
  const webhookUrl = await account.getByLabel("Webhook endpoint URL").inputValue();
  expect(webhookUrl).toMatch(/^http:\/\/localhost:4100\/api\/v1\/webhooks\/razorpay\/[A-Za-z0-9_-]{43}$/);
  await expect(
    account.getByText(/payment_link\.paid, payment_link\.expired, payment_link\.cancelled/),
  ).toBeVisible();
  // Like adding the webhook in the Razorpay dashboard with the same secret.
  expect(
    (
      await page.request.post(`${STANDIN}/_control/webhooks`, {
        data: { url: webhookUrl, secret: webhookSecret, keyId },
      })
    ).ok(),
  ).toBe(true);

  // An issued invoice: 40,000 + 18% GST = 47,200.00.
  const taxes = await api<{ id: string; name: string }[]>(page, "GET", "/tax-categories");
  const company = await api<{ id: string }>(page, "POST", "/companies", {
    name: "Malnad Coffee Works",
    region_code: "29",
  });
  await api(page, "POST", `/companies/${company.id}/addresses`, {
    kind: "billing",
    line1: "21 Hosur Road",
    city: "Bengaluru",
    region_code: "29",
    postal_code: "560030",
    country: "IN",
    is_default: true,
  });
  await api(page, "POST", "/contacts", {
    company_id: company.id,
    first_name: "Arjun",
    email: `arjun.${stamp}@malnad.example`,
    is_primary: true,
  });
  const draft = await api<{ id: string }>(page, "POST", "/invoices", {
    company_id: company.id,
    items: [
      {
        name: "Dashboard build",
        quantity: "1",
        unit_price: "40000",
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

  const customer = await browser.newContext();
  const cp = await customer.newPage();
  await cp.goto(new URL(share_url).pathname);
  await expect(cp.getByTestId("public-balance")).toHaveText("Balance due: ₹47,200.00");
  await cp.getByRole("button", { name: "Pay ₹47,200.00 now" }).click();
  await expect(cp.getByRole("heading", { name: "Test payment link (stand-in, not Razorpay)" })).toBeVisible();
  await expect(cp.getByTestId("amount")).toHaveText("47200.00 INR");
  await cp.getByRole("button", { name: "Pay with UPI" }).click();
  await expect(cp.getByText("Payment received. Thank you.")).toBeVisible();
  await expect(cp.getByText("This invoice is paid in full. Thank you.")).toBeVisible();
  await customer.close();

  await page.goto(`/invoices/${draft.id}`);
  const online = page.getByRole("list", { name: "Online payments for this invoice" });
  await expect(online.getByText("Paid")).toBeVisible();
  await nav.getByRole("link", { name: "Payments", exact: true }).click();
  const pay = page
    .getByRole("table", { name: "Payments" })
    .getByRole("row")
    .filter({ hasText: "Malnad Coffee Works" });
  await expect(pay.getByText("₹47,200.00")).toBeVisible();
  await pay.getByRole("link").first().click();
  await expect(page.getByText("Online payment (Razorpay)")).toBeVisible();
});
