import { expect, test, type Page } from "@playwright/test";

/**
 * E2E-SUB-001: recurring billing in the browser. A plan is created in the UI, a customer is put on
 * it, the first period is billed ("Bill now" runs the same engine as the background job), then the
 * subscription is paused, resumed and set to cancel at the end of the period.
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

test("E2E-SUB-001 plan, subscription, first invoice, pause, resume and cancel at period end", async ({
  page,
}) => {
  await page.goto("/signup");
  await page.getByLabel("Full name").fill("Rohan Kamath");
  await page.getByLabel("Work email").fill(`rohan.${stamp}@example.test`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill("Kamath Cloud Ops");
  await page.getByLabel("Country").selectOption("IN");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: /Good to see you/ })).toBeVisible();
  await api(page, "POST", "/tax-registrations", {
    tax_id: "29AABCK1234K1ZK",
    legal_name: "Kamath Cloud Ops Pvt Ltd",
    region_code: "29",
    address_line1: "4 Richmond Road",
    city: "Bengaluru",
    postal_code: "560025",
    is_default: true,
  });
  const company = await api<{ id: string }>(page, "POST", "/companies", {
    name: "Western Ghats Logistics",
    region_code: "29",
  });
  await api(page, "POST", `/companies/${company.id}/addresses`, {
    kind: "billing",
    line1: "18 Residency Road",
    city: "Bengaluru",
    region_code: "29",
    postal_code: "560025",
    country: "IN",
    is_default: true,
  });

  // A plan, in the UI.
  const nav = page.getByRole("complementary", { name: "Main navigation" });
  await nav.getByRole("link", { name: "Recurring billing" }).click();
  await expect(page.getByRole("heading", { name: "Recurring billing" })).toBeVisible();
  await page.getByRole("link", { name: "Plans" }).click();
  await page.getByRole("button", { name: "New plan" }).click();
  const dialog = page.getByRole("dialog", { name: "New plan" });
  await dialog.getByLabel("Plan name").fill("Cloud Ops Monthly");
  await dialog.getByLabel("Line 1 item").fill("Cloud operations retainer");
  await dialog.getByLabel("Line 1 unit price").fill("15000");
  await dialog.getByLabel("Line 1 tax").selectOption({ label: "GST 18%" });
  await dialog.getByRole("button", { name: "Create plan" }).click();
  await expect(page.getByText("Plan Cloud Ops Monthly created.")).toBeVisible();
  await expect(page.getByRole("table", { name: "Plans" }).getByText("₹15,000.00")).toBeVisible();

  // A subscription on the plan.
  await nav.getByRole("link", { name: "Recurring billing" }).click();
  await page.getByRole("link", { name: "New subscription" }).click();
  await page.getByRole("textbox", { name: "Customer", exact: true }).fill("Western Ghats");
  await page
    .getByRole("list", { name: "Matches" })
    .getByRole("button", { name: "Western Ghats Logistics" })
    .click();
  await page
    .getByLabel("Plan", { exact: true })
    .selectOption({ label: "Cloud Ops Monthly · Monthly · ₹15,000.00" });
  await page.getByRole("button", { name: "Create subscription" }).click();
  await expect(page.getByRole("heading", { name: "Cloud Ops Monthly" })).toBeVisible();
  await expect(page.getByText("Active", { exact: true })).toBeVisible();
  await expect(page.getByRole("list", { name: "Upcoming invoices" }).getByRole("listitem")).toHaveCount(3);

  // The first period is billed today.
  await page.getByRole("button", { name: "Bill now" }).click();
  const invoices = page.getByRole("table", { name: "Subscription invoices" });
  await expect(invoices.getByText("₹17,700.00").first()).toBeVisible();
  await expect(invoices.getByRole("link", { name: /^INV/ })).toHaveCount(1);
  // Bill now again: nothing more is due.
  await page.getByRole("button", { name: "Bill now" }).click();
  await expect(page.getByText("Checked: any invoice due today has been raised.")).toBeVisible();
  await expect(invoices.getByRole("link", { name: /^INV/ })).toHaveCount(1);

  // Pause, resume, cancel at period end, keep.
  await page.getByRole("button", { name: "Pause" }).click();
  await page.getByRole("dialog", { name: "Pause billing" }).getByRole("button", { name: "Pause" }).click();
  await expect(page.getByText("Paused", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByText("Resumed.")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  const cancel = page.getByRole("dialog", { name: "Cancel" });
  await cancel.getByLabel("Reason").fill("Moving to annual billing");
  await cancel.getByRole("button", { name: "Confirm cancellation" }).click();
  await expect(page.getByText("Cancels at period end")).toBeVisible();
  await page.getByRole("button", { name: "Keep subscription" }).click();
  await expect(page.getByText("The scheduled cancellation was withdrawn.")).toBeVisible();
  const history = page.getByRole("list", { name: "Subscription history" });
  for (const e of [
    "Created",
    "Invoice raised",
    "Paused",
    "Resumed",
    "Cancellation scheduled",
    "Cancellation withdrawn",
  ])
    await expect(history.getByText(e, { exact: true })).toBeVisible();

  // The invoice opens from the history and carries the service period.
  await invoices.getByRole("link", { name: /^INV/ }).click();
  await expect(page.getByText(/Service period: \d{1,2} \w{3} \d{4} – \d{1,2} \w{3} \d{4}/)).toBeVisible();
});
