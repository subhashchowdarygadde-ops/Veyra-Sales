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
async function api<T>(page: Page, path: string, body: unknown): Promise<T> {
  const csrf = (await page.context().cookies()).find((c) => c.name === "veyra_csrf")!.value;
  const res = await page.request.post(`/api/v1${path}`, { data: body, headers: { "X-CSRF-Token": csrf } });
  expect(res.status(), await res.text()).toBeLessThan(300);
  return ((await res.json()) as { data: T }).data;
}

test("E2E-005 scenario 2 in the browser: deal -> products -> quotation -> send -> customer accepts -> sales order", async ({
  page,
  browser,
}) => {
  await onboard(page, "Nisha Rao", "Rao Analytics");
  await api(page, "/tax-registrations", {
    tax_id: "29AABCS4321K1ZA",
    legal_name: "Rao Analytics Pvt Ltd",
    address_line1: "4 Residency Road",
    city: "Bengaluru",
    postal_code: "560025",
    is_default: true,
  });
  const nav = page.getByRole("complementary", { name: "Main navigation" });

  // Catalogue: one service through the UI.
  await nav.getByRole("link", { name: "Products" }).click();
  await page.getByRole("button", { name: "New product or service" }).click();
  const pd = page.getByRole("dialog", { name: "New product or service" });
  await pd.getByLabel("Name").fill("Analytics setup");
  await pd.getByLabel("SAC").fill("8471"); // goods code on a service: rejected
  await pd.getByLabel("Selling price (INR)").fill("40000");
  await pd.getByLabel("Tax category").selectOption({ label: "GST 18%" });
  await pd.getByRole("button", { name: "Create" }).click();
  await expect(pd.getByText("Enter a 6-digit SAC such as 998314")).toBeVisible();
  await pd.getByLabel("SAC").fill("998313");
  await pd.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("cell", { name: "Analytics setup", exact: true })).toBeVisible();

  // Customer and deal (set up through the API; the CRM screens are covered by E2E-003/004).
  const company = await api<{ id: string }>(page, "/companies", { name: "Lotus Retail", region_code: "29" });
  const contact = await api<{ id: string }>(page, "/contacts", {
    company_id: company.id,
    first_name: "Kiran",
    email: `kiran.${stamp}@lotus.example`,
  });
  const deal = await api<{ id: string }>(page, "/deals", {
    name: "Lotus dashboards",
    company_id: company.id,
    primary_contact_id: contact.id,
  });

  // Add products to the deal: the deal value follows.
  await page.goto(`/deals/${deal.id}`);
  await page.getByRole("button", { name: "Add products" }).click();
  await page.getByRole("button", { name: "Add product" }).click();
  await page.getByLabel("Deal product 1", { exact: true }).selectOption({ label: "Analytics setup" });
  await page.getByLabel("Deal product 1 quantity").fill("2");
  await page.getByLabel("Deal product 1 discount").fill("10");
  await page.getByRole("button", { name: "Save products" }).click();
  await expect(page.getByText("₹72,000.00").first()).toBeVisible();

  // Generate the quotation from the deal; totals come from the API preview.
  await page.getByRole("link", { name: "Create quotation" }).click();
  await expect(page.getByRole("heading", { name: "New quotation" })).toBeVisible();
  await expect(page.getByLabel("Line 1 name")).toHaveValue("Analytics setup");
  const totals = page.getByLabel("Totals");
  await expect(totals.getByText("CGST @ 9%")).toBeVisible();
  await expect(page.getByTestId("grand-total")).toHaveText("₹84,960.00");
  await page.getByLabel("Notes to the customer").fill("Kick-off within a week of acceptance.");
  await page.getByRole("button", { name: "Create draft quotation" }).click();

  // Quotation page: send by email.
  await expect(page.getByRole("heading", { name: /^QT\/\d{2}-\d{2}\/00001$/ })).toBeVisible();
  await page.getByRole("button", { name: "Send" }).click();
  const send = page.getByRole("dialog", { name: /^Send QT/ });
  await expect(send.getByLabel("To")).toHaveValue(`kiran.${stamp}@lotus.example`);
  await send.getByRole("button", { name: "Send by email" }).click();
  await expect(page.getByText(/is queued\.$/)).toBeVisible();
  const link = await page.getByLabel("Customer link URL").inputValue();
  expect(link).toMatch(/\/q\/[A-Za-z0-9_-]{40,}$/);

  // The customer opens the link in a separate browser (no session) and accepts.
  const customer = await browser.newContext();
  const cp = await customer.newPage();
  await cp.goto(link);
  await expect(cp.getByText("Quotation from Rao Analytics")).toBeVisible();
  await expect(cp.getByTestId("grand-total")).toHaveText("₹84,960.00");
  const pdf = await cp.request.get(`${link.replace("/q/", "/api/v1/public/quotations/")}/pdf`);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  await cp.getByRole("button", { name: "Accept quotation" }).click();
  await cp.getByLabel("Your name").fill("Kiran Shetty");
  await cp.getByRole("button", { name: "Confirm acceptance" }).click();
  await expect(cp.getByText(/Accepted by Kiran Shetty/)).toBeVisible();
  await customer.close();

  // Back in VEYRA Sales: accepted, complete history, then a sales order.
  await page.reload();
  await expect(page.getByText(/Accepted by Kiran Shetty .* through the customer link/)).toBeVisible();
  const history = page.getByRole("list", { name: "Quotation history" });
  await expect(history.getByText("Created · v1")).toBeVisible();
  await expect(history.getByText("Sent · v1")).toBeVisible();
  await expect(history.getByText("Accepted · v1")).toBeVisible();
  await expect(history.getByText("Customer: Kiran Shetty")).toBeVisible();
  await page.getByRole("button", { name: "Create sales order" }).click();
  const so = page.getByRole("dialog", { name: "Create sales order" });
  await so.getByLabel("Customer PO number").fill("PO-2211");
  await so.getByRole("button", { name: "Create sales order" }).click();
  await expect(page.getByRole("heading", { name: /^SO\/\d{2}-\d{2}\/00001$/ })).toBeVisible();
  await expect(page.getByTestId("grand-total")).toHaveText("₹84,960.00");
  await page.getByRole("button", { name: "Start work" }).click();
  await expect(page.getByRole("list", { name: "Order history" }).getByText("In progress")).toBeVisible();

  // The sales report reflects it.
  await nav.getByRole("link", { name: "Sales report" }).click();
  await expect(page.getByText("100.0%")).toBeVisible();
});
