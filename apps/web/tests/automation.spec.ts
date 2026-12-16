import { expect, test, type Page } from "@playwright/test";

/**
 * E2E-AUT-001: automation rules and notifications. An owner turns on email copies for follow-up
 * reminders, has a call that is already due, checks the rules now, sees the unread badge, opens the
 * reminder from Notifications (which marks it read and goes to the customer), and the badge clears.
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

test("E2E-AUT-001 owner sets a rule, a due call becomes a notification, opening it marks it read", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto("/signup");
  await page.getByLabel("Full name").fill("Rohan Kamath");
  await page.getByLabel("Work email").fill(`rohan.${stamp}@example.test`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill("Udupi Signal Labs");
  await page.getByLabel("Country").selectOption("IN");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: /Good to see you/ })).toBeVisible();
  const company = await api<{ id: string }>(page, "POST", "/companies", {
    name: "Malpe Fisheries",
    region_code: "29",
  });
  await api(page, "POST", "/activities", {
    type: "call",
    title: "Call Malpe about the renewal",
    company_id: company.id,
    due_at: new Date(Date.now() - 60 * 60_000).toISOString(),
  });

  // Settings → Automation: turn on email copies of follow-up reminders.
  await page.getByRole("navigation").getByRole("link", { name: "Automation" }).click();
  await expect(page.getByRole("heading", { name: "Automation" })).toBeVisible();
  const row = page.getByTestId("rule-follow_up_due");
  await row.getByLabel("Follow-up reminders email copy").check();
  await expect(page.getByText("Saved.")).toBeVisible();
  await expect(row.getByLabel("Follow-up reminders email copy")).toBeChecked();
  await page.getByRole("button", { name: "Check rules now" }).click();
  await expect(page.getByText(/Rules checked now: 1 new notification/)).toBeVisible();

  // The badge appears on the next page; the reminder is in Notifications.
  await page
    .getByRole("navigation")
    .getByRole("link", { name: /Notifications/ })
    .click();
  await expect(page.getByTestId("unread-badge")).toHaveText("1");
  const list = page.getByRole("list", { name: "Notifications" });
  await expect(list.getByText("Call due", { exact: false })).toBeVisible();
  await list.getByRole("button", { name: "Overdue: Call Malpe about the renewal" }).click();
  await expect(page).toHaveURL(new RegExp(`/companies/${company.id}$`));
  await expect(page.getByTestId("unread-badge")).toHaveCount(0);
});
