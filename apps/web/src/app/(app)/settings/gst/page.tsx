import { redirect } from "next/navigation";

/** Old address of the tax registrations page; kept so saved links keep working. */
export default function GstSettingsRedirect() {
  redirect("/settings/tax-registrations");
}
