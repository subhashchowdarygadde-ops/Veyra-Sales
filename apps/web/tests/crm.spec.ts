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

test("E2E-003 scenario 1 in the browser: a lead becomes a customer with a deal that is won", async ({
  page,
}) => {
  await onboard(page, "Meera Iyer", "Iyer Uniforms");
  const nav = page.getByRole("complementary", { name: "Main navigation" });

  // Create a lead
  await nav.getByRole("link", { name: "Leads" }).click();
  await expect(page.getByRole("heading", { name: "No leads yet" })).toBeVisible();
  await page.getByRole("button", { name: "New lead" }).first().click();
  const leadDialog = page.getByRole("dialog", { name: "New lead" });
  await leadDialog.getByLabel("First name").fill("Arjun");
  await leadDialog.getByLabel("Last name").fill("Menon");
  await leadDialog.getByLabel("Company").fill("Sunrise Textiles");
  await leadDialog.getByLabel("Email").fill(`arjun.${stamp}@sunrisetextiles.in`);
  await leadDialog.getByLabel("Phone").fill("+91 99000 11111");
  await leadDialog.getByLabel("State").selectOption("29");
  await leadDialog.getByRole("button", { name: "Create lead" }).click();
  await expect(page.getByRole("heading", { name: "Arjun Menon" })).toBeVisible();

  // Log a call on the lead's timeline
  await page.getByRole("button", { name: "Add" }).click();
  await page.getByLabel("Type").selectOption("call");
  await page.getByLabel("Title").fill("Intro call");
  await page.getByRole("button", { name: "Add activity" }).click();
  await expect(
    page.getByRole("list", { name: "Activities and notes" }).getByText("Intro call"),
  ).toBeVisible();

  // Convert is only possible once qualified
  await expect(page.getByRole("button", { name: "Convert" })).toBeDisabled();
  await page.getByLabel("Lead status").selectOption("qualified");
  await expect(page.getByRole("button", { name: "Convert" })).toBeEnabled();
  await page.getByRole("button", { name: "Convert" }).click();
  const convert = page.getByRole("dialog", { name: /Convert LD-00001/ });
  // The lead's country and state carry over to the new customer.
  await expect(convert.getByLabel("Country")).toHaveValue("IN");
  await expect(convert.getByLabel("State")).toHaveValue("29");
  await convert.getByLabel("Tax status").selectOption("registered");
  await convert.getByLabel("GSTIN", { exact: true }).fill("29AABCS4321K1ZB"); // wrong check digit first
  await convert.getByLabel("Value").fill("450000");
  await convert.getByRole("button", { name: "Convert lead" }).click();
  await expect(convert.getByText("Check the GSTIN: format, state code and check digit")).toBeVisible();
  await convert.getByLabel("GSTIN", { exact: true }).fill("29AABCS4321K1ZA");
  await convert.getByRole("button", { name: "Convert lead" }).click();

  // Customer 360
  await expect(page.getByRole("heading", { name: "Sunrise Textiles" })).toBeVisible();
  await expect(page.getByText("29AABCS4321K1ZA")).toBeVisible();
  await expect(page.getByRole("region", { name: "Contacts" }).getByText("Arjun Menon")).toBeVisible();
  await expect(page.getByRole("region", { name: "Timeline" }).getByText("Intro call")).toBeVisible();
  await expect(page.getByTestId("customer-outstanding")).toHaveText("₹0.00"); // billing summary, nothing invoiced yet
  await page.getByRole("link", { name: "Sunrise Textiles opportunity" }).click();

  // Win the deal
  await expect(page.getByRole("heading", { name: "Sunrise Textiles opportunity" })).toBeVisible();
  await expect(page.getByText("₹4,50,000.00").first()).toBeVisible();
  await page.getByRole("button", { name: "Mark won" }).click();
  await expect(page.getByText(/^Won on/)).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Stage history" }).getByText("Qualification → Closed Won"),
  ).toBeVisible();
  await page.getByRole("link", { name: "Sunrise Textiles" }).last().click();
  await expect(page.getByText("Customer", { exact: true })).toBeVisible();
});

test("E2E-004 deals board: move a deal between stages and record why it was lost", async ({ page }) => {
  await onboard(page, "Kabir Shah", "Shah Logistics");
  const nav = page.getByRole("complementary", { name: "Main navigation" });

  await nav.getByRole("link", { name: "Companies" }).click();
  await page.getByRole("button", { name: "New company" }).first().click();
  const co = page.getByRole("dialog", { name: "New company" });
  await co.getByLabel("Company name").fill("Orbit Freight");
  await co.getByRole("button", { name: "Create company" }).click();
  await expect(page.getByRole("heading", { name: "Orbit Freight" })).toBeVisible();

  await page.getByRole("button", { name: "New deal" }).click();
  const dealDialog = page.getByRole("dialog", { name: "New deal" });
  await dealDialog.getByLabel("Deal name").fill("Fleet tracking");
  await dealDialog.getByLabel("Value").fill("125000.50");
  await expect(dealDialog.getByLabel("Currency")).toHaveValue(""); // customer's billing currency
  await dealDialog.getByRole("button", { name: "Create deal" }).click();
  await expect(page.getByRole("region", { name: "Deals" }).getByText("Fleet tracking")).toBeVisible();

  await nav.getByRole("link", { name: "Deals" }).click();
  const board = page.getByLabel("New Business board");
  await expect(
    board.getByRole("region", { name: "Qualification" }).getByText("Fleet tracking"),
  ).toBeVisible();
  await board.getByLabel("Move Fleet tracking").selectOption({ label: "Move to Proposal" });
  await expect(board.getByRole("region", { name: "Proposal" }).getByText("Fleet tracking")).toBeVisible();
  await expect(
    board.getByRole("region", { name: "Proposal" }).getByText("₹1.3L · weighted ₹62,500.25"),
  ).toBeVisible();

  await board.getByLabel("Move Fleet tracking").selectOption({ label: "Move to Closed Lost" });
  const lost = page.getByRole("dialog", { name: "Mark deal as lost" });
  await lost.getByLabel("Why was it lost?").fill("Chose a competitor");
  await lost.getByRole("button", { name: "Mark lost" }).click();
  await expect(board.getByRole("region", { name: "Closed Lost" }).getByText("Fleet tracking")).toBeVisible();

  await page.getByRole("button", { name: "List" }).click();
  await expect(page.getByRole("cell", { name: "Lost" })).toBeVisible();
});
