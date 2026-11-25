/**
 * The shell's tamper notice (docs/security.md): shown to people who may read the org's audit log while it has open
 * tamper alerts, linking to them; not shown to anyone else; gone once the alerts are resolved.
 */

import { axe, demoOrgId, expect, signInFast, sql, test } from "./support";
import { randomUUID } from "node:crypto";

test.afterEach(async () => {
  await sql("delete from core_platform.audit_log where action like 'platform:trust:%'").catch(() => undefined);
});

test("an Org Owner sees the notice and its link, a member without the audit log doesn't", async ({ page, browser }) => {
  const org = await demoOrgId();
  await sql(
    `insert into core_platform.audit_log (id, kind, org_id, actor_type, action, source, details)
     values ($1, 'admin_change', $2, 'system', 'platform:trust:tamper-detected', 'core-platform',
             '{"check":"seal-mismatch","recordKind":"role_assignments","stateKey":"org:x"}')`,
    [randomUUID(), org],
  );
  await signInFast(page, "owner");
  const notice = page.getByTestId("tamper-notice");
  // The shell keeps the answer for a few seconds.
  await expect(async () => {
    await page.goto("/demo");
    await expect(notice).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(notice).toContainText("changed outside core-platform");
  await expect(notice.getByRole("link", { name: "See the alerts in the audit log" })).toHaveAttribute(
    "href",
    /\/admin\/security\/audit\?action=platform:trust:tamper-detected/,
  );
  await axe(page);
  await page.emulateMedia({ colorScheme: "dark" });
  await axe(page);

  const other = await browser.newPage();
  await signInFast(other, "noRoles");
  await other.goto("/demo");
  await expect(other.getByTestId("tamper-notice")).toHaveCount(0);
  await other.close();
});
