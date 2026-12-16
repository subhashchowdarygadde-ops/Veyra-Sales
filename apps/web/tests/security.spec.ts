import { expect, test } from "@playwright/test";
import pg from "pg";

/**
 * E2E-SEC-001: password self-service in the browser, under the production build's security headers.
 * A user signs up, changes their password on "Your account", forgets it, asks for a reset link
 * (read from the outgoing email queue, as it would arrive), sets a new one and signs in with it.
 */
const PASSWORD = "correct-horse-battery";
const stamp = Date.now();
const OWNER_DB = process.env.E2E_DATABASE_OWNER_URL ?? "postgres://postgres@localhost:5432/veyra_sales_e2e";

async function resetLink(address: string) {
  const c = new pg.Client({ connectionString: OWNER_DB });
  await c.connect();
  try {
    const { rows } = await c.query<{ body_text: string; organization_id: string | null }>(
      `SELECT body_text, organization_id FROM email_messages WHERE related_type = 'password_reset' AND $1 = ANY(to_addresses)
        ORDER BY created_at DESC LIMIT 1`,
      [address],
    );
    expect(rows[0]?.organization_id, "a system email belongs to no organization").toBeNull();
    const m = rows[0]?.body_text.match(/https?:\/\/\S+\/reset-password#token=[\w-]+/);
    expect(m, "reset email").toBeTruthy();
    return new URL(m![0]);
  } finally {
    await c.end();
  }
}

test("E2E-SEC-001 change password, forget it, reset it by emailed link, sign in again", async ({ page }) => {
  test.setTimeout(120_000);
  const email = `meera.${stamp}@example.test`;

  // The pages carry the security headers.
  const login = await page.goto("/login");
  const headers = login!.headers();
  expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(headers["content-security-policy"]).toContain("object-src 'none'");
  expect(headers["x-frame-options"]).toBe("DENY");

  await page.goto("/signup");
  await page.getByLabel("Full name").fill("Meera Pillai");
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill("Kochi Harbour Traders");
  await page.getByLabel("Country").selectOption("IN");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { name: /Good to see you/ })).toBeVisible();

  // Change the password on "Your account", reached from the name in the sidebar.
  await page.getByRole("link", { name: "Meera Pillai" }).click();
  await expect(page.getByRole("heading", { name: "Your account" })).toBeVisible();
  await page.getByLabel("Current password").fill("not-the-password");
  await page.getByLabel("New password", { exact: true }).fill("first-new-passphrase");
  await page.getByLabel("Repeat the new password").fill("first-new-passphrase");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("The current password is incorrect").first()).toBeVisible();
  await page.getByLabel("Current password").fill(PASSWORD);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText(/Password changed\. You were not signed in anywhere else\./)).toBeVisible();

  // Signed out, the user has forgotten it.
  await page.context().clearCookies();
  await page.goto("/login");
  await expect(page.getByRole("link", { name: "Forgot your password?" })).toHaveAttribute(
    "href",
    "/forgot-password",
  );
  await page.goto("/forgot-password");
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Email me a reset link" }).click();
  await expect(page.getByText(/a reset link is on its way/)).toBeVisible();

  const link = await resetLink(email);
  await page.goto(link.pathname + link.hash);
  // The token is removed from the address bar once read.
  await expect(page).toHaveURL(/\/reset-password$/);
  await page.getByLabel("New password", { exact: true }).fill("second-new-passphrase");
  await page.getByLabel("Repeat the new password").fill("second-new-passphrase");
  await page.getByRole("button", { name: "Set new password" }).click();
  await expect(page.getByText("Your password is changed and you are signed out everywhere.")).toBeVisible();

  // The same link does not work twice (a fresh page load, not a same-page hash change).
  await page.goto("/login");
  await page.goto(link.pathname + link.hash);
  await page.getByLabel("New password", { exact: true }).fill("third-new-passphrase");
  await page.getByLabel("Repeat the new password").fill("third-new-passphrase");
  await page.getByRole("button", { name: "Set new password" }).click();
  await expect(page.getByText(/expired or was already used/)).toBeVisible();

  await page.goto("/login");
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill("second-new-passphrase");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: /Good to see you/ })).toBeVisible();
});
