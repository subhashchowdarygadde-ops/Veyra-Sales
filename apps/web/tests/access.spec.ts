import { expect, test, type Page } from "@playwright/test";

const PASSWORD = "correct-horse-battery";
const stamp = Date.now();

async function ownerWithOrganization(page: Page, name: string, org: string) {
  await page.goto("/signup");
  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Work email").fill(`${name.split(" ")[0]!.toLowerCase()}.${stamp}@example.test`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill(org);
  await page.getByLabel("Country").selectOption("IN");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: /Good to see you/ })).toBeVisible();
}

test("E2E-ACC-001 an admin builds a custom role with the guided editor, invites a team in bulk, and the invitee gets exactly that access", async ({
  page,
  browser,
}) => {
  await ownerWithOrganization(page, "Anita Rao", "Rao Traders");

  // ---- Create a role in five steps
  await page.getByRole("link", { name: "Roles & Permissions" }).click();
  await expect(page.getByRole("heading", { name: "Roles & Permissions" })).toBeVisible();
  await expect(
    page.getByRole("article", { name: "Administrator" }).getByText("Full access", { exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Create role" }).click();
  await page.getByLabel("Role name").fill("Field Sales");
  await page.getByLabel("Description").fill("Visits customers and works their own leads.");
  await page.getByRole("button", { name: "Continue" }).click();

  // Step 2: modules
  await page.getByLabel("Search modules").fill("lead");
  await page.getByRole("checkbox", { name: /^Leads/ }).check();
  await page.getByLabel("Search modules").fill("");
  await page.getByRole("checkbox", { name: /^Deals \/ Opportunities/ }).check();
  await page.getByRole("button", { name: "Continue" }).click();

  // Step 3: actions; editing needs viewing, so View stays ticked
  const leads = page.getByRole("region", { name: "Leads" });
  await leads.getByLabel(/Create and edit leads/).check();
  await expect(leads.getByLabel(/View leads/)).toBeChecked();
  await expect(leads.getByText("2 of 7 actions")).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();

  // Step 4: record access
  await page.getByRole("button", { name: "Only their records" }).click();
  await expect(
    page
      .getByRole("radiogroup", { name: "Leads: records" })
      .getByRole("radio", { name: /Only their records/ }),
  ).toBeChecked();
  await page.getByRole("button", { name: "Continue" }).click();

  // Step 5: review in plain words, no permission codes
  const summary = page.getByRole("list", { name: "Permission summary" });
  await expect(summary).toContainText("Leads");
  await expect(summary).toContainText("Create and edit leads");
  await expect(summary).toContainText("Only their records");
  await expect(summary).not.toContainText("lead:");
  await page.getByRole("button", { name: "Create role" }).click();
  const card = page.getByRole("article", { name: "Field Sales" });
  await expect(card).toContainText("0 users");
  await expect(card).toContainText("Leads");

  // ---- Bulk invitation: paste a list, review, adjust roles, send
  await page.getByRole("link", { name: "Users & Access" }).click();
  await page.getByRole("button", { name: "Invite users" }).click();
  const dialog = page.getByRole("dialog", { name: "Invite users" });
  await dialog.getByRole("button", { name: "Paste a list" }).click();
  await dialog.getByLabel("Role").selectOption({ label: "Field Sales" });
  const kiran = `kiran.${stamp}@example.test`;
  const leela = `leela.${stamp}@example.test`;
  await dialog
    .getByLabel("Email addresses")
    .fill(`Kiran Das <${kiran}>, ${leela}\nnot-an-email\nsales-team@example.test ${kiran}`);
  await dialog.getByRole("button", { name: "Review" }).click();
  const table = dialog.getByRole("table", { name: "People to invite" });
  await expect(table.getByRole("row")).toHaveCount(6);
  await expect(dialog.getByLabel("Summary")).toContainText("3 to invite");
  await expect(dialog.getByLabel("Summary")).toContainText("1 invalid email");
  await expect(dialog.getByLabel("Summary")).toContainText("1 duplicate");
  await expect(dialog.getByText(/look(s)? like a shared or group mailbox/)).toBeVisible();
  await dialog.getByRole("button", { name: "Remove sales-team@example.test" }).click();
  await dialog.getByLabel(`Role for ${leela}`).selectOption({ label: "Viewer" });
  await dialog.getByLabel("Personal message").fill("Welcome aboard!");
  await dialog.getByRole("button", { name: "Send 2 invitations" }).click();
  await expect(dialog.getByText("2 invitations sent.")).toBeVisible();
  const kiranLink = await dialog.getByLabel(`Invitation link for ${kiran}`).inputValue();
  await dialog.getByRole("button", { name: "Done" }).click();

  await page.getByRole("button", { name: /^Invitations/ }).click();
  const invitations = page.getByRole("table", { name: "Invitations" });
  await expect(invitations.getByRole("row", { name: new RegExp(kiran) })).toContainText("Field Sales");
  await expect(invitations.getByRole("row", { name: new RegExp(leela) })).toContainText("Viewer");

  // ---- Kiran accepts: one-time account creation
  const ctx = await browser.newContext();
  const kp = await ctx.newPage();
  await kp.goto(new URL(kiranLink).pathname);
  await expect(kp.getByRole("heading", { name: "Join Rao Traders" })).toBeVisible();
  await expect(kp.getByText(/invited .* as Field Sales/)).toBeVisible();
  await expect(kp.getByLabel("Full name")).toHaveValue("Kiran Das");
  await kp.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await kp.getByLabel("Confirm password").fill(PASSWORD);
  await kp.getByRole("button", { name: "Create account and join" }).click();
  await expect(kp.getByRole("heading", { name: /Good to see you, Kiran/ })).toBeVisible();
  const nav = kp.getByRole("complementary", { name: "Main navigation" });
  await expect(nav.getByRole("link", { name: "Leads" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Deals" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Invoices" })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: "Roles & Permissions" })).toHaveCount(0);
  // The link is single-use.
  const again = await browser.newContext();
  const ap = await again.newPage();
  await ap.goto(new URL(kiranLink).pathname);
  await expect(ap.getByRole("heading", { name: "Invitation already accepted" })).toBeVisible();
  await again.close();

  // Signing in later needs no registration.
  await ctx.clearCookies();
  await kp.goto("/login");
  await kp.getByLabel("Work email").fill(kiran);
  await kp.getByLabel("Password").fill(PASSWORD);
  await kp.getByRole("button", { name: "Sign in" }).click();
  await expect(kp.getByRole("heading", { name: /Good to see you, Kiran/ })).toBeVisible();

  // ---- Owner manages access: revoke Leela's invitation, deactivate Kiran
  await page.reload();
  await page.getByRole("button", { name: /^Invitations/ }).click();
  await page
    .getByRole("row", { name: new RegExp(leela) })
    .getByRole("button", { name: "Revoke" })
    .click();
  await page
    .getByRole("dialog", { name: "Revoke invitation" })
    .getByRole("button", { name: "Revoke invitation" })
    .click();
  await expect(page.getByText(`The invitation for ${leela} was revoked`)).toBeVisible();
  await page.getByRole("button", { name: "Accepted" }).click();
  await expect(page.getByRole("table", { name: "Invitations" })).toContainText(kiran);

  await page.getByRole("button", { name: "Active users" }).click();
  const users = page.getByRole("table", { name: "Users" });
  await users
    .getByRole("row", { name: /Kiran Das/ })
    .getByRole("button", { name: "Deactivate" })
    .click();
  await page
    .getByRole("dialog", { name: "Deactivate user" })
    .getByRole("button", { name: "Deactivate" })
    .click();
  await expect(users.getByRole("row", { name: /Kiran Das/ })).toHaveCount(0);
  await page.getByLabel("Status").selectOption("disabled");
  await expect(users.getByRole("row", { name: /Kiran Das/ })).toContainText("Deactivated");

  // Kiran's very next request is refused by the API.
  await kp.goto("/leads");
  await expect(kp).not.toHaveURL(/\/leads$/);
  await ctx.close();
});
