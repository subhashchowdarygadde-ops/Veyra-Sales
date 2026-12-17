import { expect, test, type Page } from "@playwright/test";

const PASSWORD = "correct-horse-battery";
const stamp = Date.now();

async function signUp(page: Page, name: string, email: string) {
  await page.goto("/signup");
  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
}

test("E2E-001 owner onboards, adds a GSTIN, invites a rep; the rep sees a restricted workspace", async ({
  page,
  browser,
}) => {
  // Sign up and onboard
  await signUp(page, "Priya Shah", `priya.${stamp}@example.test`);
  await expect(page.getByRole("heading", { name: "Set up your organization" })).toBeVisible();
  await page.getByLabel("Business name").fill("Shah Consulting");
  // India: currency and financial year follow the country.
  await page.getByLabel("Country").selectOption("IN");
  await expect(page.getByLabel("Currency")).toHaveValue("INR");
  await expect(page.getByLabel("Financial year starts")).toHaveValue("4");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: /Good to see you, Priya/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "Add your GST registration" })).toBeVisible();

  // GST registration: invalid checksum is rejected inline, then a valid one is saved
  await page.getByRole("link", { name: "Tax registrations" }).click();
  await page.getByRole("button", { name: "Add GSTIN" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Add GSTIN" });
  await dialog.getByLabel("GSTIN").fill("27AAPFU0939F1ZA");
  await dialog.getByLabel("Legal name (as registered)").fill("Shah Consulting LLP");
  await dialog.getByLabel("Address", { exact: true }).fill("12 FC Road");
  await dialog.getByLabel("City").fill("Pune");
  await dialog.getByLabel("PIN code").fill("411004");
  await dialog.getByRole("button", { name: "Add registration" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Check the GSTIN: format and check digit");
  await dialog.getByLabel("GSTIN").fill("27AAPFU0939F1ZV");
  await dialog.getByRole("button", { name: "Add registration" }).click();
  await expect(page.getByRole("cell", { name: "27AAPFU0939F1ZV" })).toBeVisible();
  await expect(page.getByText("Default")).toBeVisible();

  // Invite a sales rep
  await page.getByRole("link", { name: "Users & Access" }).click();
  await page.getByRole("button", { name: "Invite users" }).click();
  const invite = page.getByRole("dialog", { name: "Invite users" });
  await invite.getByLabel("Default role").selectOption({ label: "Sales Representative" });
  await invite.getByLabel("Email 1").fill(`ravi.${stamp}@example.test`);
  await invite.getByRole("button", { name: "Review" }).click();
  await invite.getByRole("button", { name: "Send 1 invitation" }).click();
  // Email delivery is off in this environment, so the dialog shows the link instead.
  const link = await invite.getByLabel(`Invitation link for ravi.${stamp}@example.test`).inputValue();
  expect(link).toContain("/invite/");
  await invite.getByRole("button", { name: "Done" }).click();

  // The rep accepts in a separate browser context
  const repContext = await browser.newContext();
  const rep = await repContext.newPage();
  await rep.goto(new URL(link).pathname);
  await rep.getByLabel("Full name").fill("Ravi Kumar");
  await rep.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await rep.getByLabel("Confirm password").fill(PASSWORD);
  await rep.getByRole("button", { name: "Create account and join" }).click();
  await expect(rep.getByRole("heading", { name: /Good to see you, Ravi/ })).toBeVisible();
  // Navigation adapts to permissions: a rep sees Users but not Audit log or Roles.
  const nav = rep.getByRole("complementary", { name: "Main navigation" });
  await expect(nav.getByRole("link", { name: "Users & Access" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Audit log" })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: "Roles & Permissions" })).toHaveCount(0);
  // And the API refuses even if the rep goes to the page directly.
  await rep.goto("/settings/audit");
  // (Next.js renders its own empty route-announcer alert, so match ours by text.)
  await expect(
    rep.getByRole("alert").filter({ hasText: "Your role doesn't allow this (Settings: View the audit log)" }),
  ).toBeVisible();
  await repContext.close();

  // Owner sees the history in the audit log
  await page.getByRole("link", { name: "Audit log" }).click();
  await expect(page.getByRole("cell", { name: "member.joined" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "tax_registration.created" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "organization.created" })).toBeVisible();
});

test("E2E-002 signed-out users are sent to login, and bad credentials show one generic error", async ({
  page,
}) => {
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Work email").fill(`nobody.${stamp}@example.test`);
  await page.getByLabel("Password").fill("wrong-password-123");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Email or password is incorrect" })).toBeVisible();
});
