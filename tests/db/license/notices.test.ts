/**
 * License notice emails (feature 009 task T044, FR-025 to FR-027, research R10): when each kind is due, one per run,
 * sent once even with repeats and concurrent runs, failures retried, renewals, stage audit, recipients and brand.
 */
import { describe, expect, it } from "vitest";

import { builtInRole, worlds } from "../authz/helpers.ts";
import { factories } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { DAY_MS, licenseWorld } from "./helpers.ts";

describe("license notices", () => {
  const database = migratedDatabase();
  const world = licenseWorld(database);
  const make = factories(database);
  const { assign } = worlds(database);
  const END = new Date("2031-06-01T00:00:00.000Z");
  const at = (days: number) => new Date(END.getTime() + days * DAY_MS);

  async function orgWithGrant(ends = END) {
    const w = world();
    const org = await w.org();
    await make.entitlement(org.org.id, { module_id: "reports", expires_at: ends });
    return { w, ...org };
  }

  const mailTo = (email: unknown) => world().setup.mail.sent.filter((message) => message.to === String(email));
  const notices = async (orgId: unknown) =>
    database().query<{ kind: string; sent_at: Date | null }>(
      "select kind, sent_at from core_platform.license_notices where org_id = $1 order by claimed_at, kind",
      [orgId],
    );
  const stageAudit = async (orgId: unknown) =>
    database().query<{ details: { stage: string; at: string }; actor_type: string }>(
      "select details, actor_type from core_platform.audit_log where org_id = $1 and action = 'license.stage_changed' order by at, id",
      [orgId],
    );

  it("sends each kind from its day, the latest due only, and claims the ones it skips", async () => {
    const { org, owner } = await orgWithGrant();
    const run = (days: number) => world().setup.cp.licensing.sendNotices({ now: at(days) });
    await run(-31);
    expect(mailTo(owner.email)).toHaveLength(0);
    await run(-30);
    expect(mailTo(owner.email).map((mail) => mail.subject)).toEqual([expect.stringMatching(/ends in 30 days/)]);
    // Offline for a while: only the latest due kind is sent; expiring-7 is claimed unsent.
    await run(-1);
    expect(mailTo(owner.email).at(-1)?.subject).toMatch(/ends in 1 day/);
    expect(await notices(org.id)).toEqual([
      { kind: "expiring-30", sent_at: expect.any(Date) },
      { kind: "expiring-1", sent_at: expect.any(Date) },
      { kind: "expiring-7", sent_at: null },
    ]);
    await run(0);
    await run(14);
    await run(44);
    expect(mailTo(owner.email).map((mail) => mail.subject.replace(/ for .*/, ""))).toEqual([
      "Reports",
      "Reports",
      "The Reports license",
      "Reports",
      "Reports",
    ]);
    expect(
      mailTo(owner.email)
        .slice(2)
        .map((mail) => mail.subject),
    ).toEqual([
      expect.stringMatching(/has ended/),
      expect.stringMatching(/read-only/),
      expect.stringMatching(/locked/),
    ]);
  });

  it("sends each email once over three runs and two concurrent runs (SC-007)", async () => {
    const { owner } = await orgWithGrant();
    const cp = world().setup.cp;
    await cp.licensing.sendNotices({ now: at(-6) });
    await cp.licensing.sendNotices({ now: at(-6) });
    await cp.licensing.sendNotices({ now: at(-6) });
    expect(mailTo(owner.email)).toHaveLength(1);
    await Promise.all([cp.licensing.sendNotices({ now: at(1) }), cp.licensing.sendNotices({ now: at(1) })]);
    expect(mailTo(owner.email)).toHaveLength(2);
  });

  it("releases the claim when a send fails, audits it, and the next run sends it", async () => {
    const { org, owner } = await orgWithGrant();
    const mail = world().setup.mail;
    const send = mail.send;
    mail.send = async (message) => {
      if (message.to === String(owner.email)) throw new Error("Simulated mail failure");
      return send(message);
    };
    let result: { failed: number };
    try {
      result = await world().setup.cp.licensing.sendNotices({ now: at(-3) });
    } finally {
      mail.send = send;
    }
    expect(result.failed).toBeGreaterThanOrEqual(1);
    // Only the skipped kind's claim is left; the failed one was released.
    expect(await notices(org.id)).toEqual([{ kind: "expiring-30", sent_at: null }]);
    const [failed] = await database().query<{ details: Record<string, unknown> }>(
      "select details from core_platform.audit_log where org_id = $1 and action = 'license.notice_failed'",
      [org.id],
    );
    expect(failed?.details).toMatchObject({ module: "reports", kind: "expiring-7" });
    await world().setup.cp.licensing.sendNotices({ now: at(-3) });
    expect(mailTo(owner.email)).toHaveLength(1);
  });

  it("sends a notice a stopped run claimed, once its claim is 30 minutes old (code review P1 #15)", async () => {
    const { org, owner } = await orgWithGrant();
    // A run claimed expiring-7 at day -6 and stopped before sending it.
    await database().query(
      "insert into core_platform.license_notices (id, org_id, module_id, kind, ends_at, claimed_at) values (gen_random_uuid(), $1, 'reports', 'expiring-7', $2, $3)",
      [org.id, END, at(-6)],
    );
    await world().setup.cp.licensing.sendNotices({ now: new Date(at(-6).getTime() + 10 * 60_000) });
    expect(mailTo(owner.email)).toHaveLength(0);
    await world().setup.cp.licensing.sendNotices({ now: new Date(at(-6).getTime() + 31 * 60_000) });
    expect(mailTo(owner.email).map((mail) => mail.subject)).toEqual([expect.stringMatching(/ends in 7 days/)]);
    // The earlier kind it skips is claimed unsent, as always.
    expect(await notices(org.id)).toEqual([
      { kind: "expiring-30", sent_at: null },
      { kind: "expiring-7", sent_at: expect.any(Date) },
    ]);
  });

  it("keeps a notice that reached some owners, so they don't get it again (review of PR #9)", async () => {
    const { org, owner } = await orgWithGrant();
    const second = await make.user();
    await make.orgMember(org.id, second.id);
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: second.id });
    const mail = world().setup.mail;
    const send = mail.send;
    mail.send = async (message) => {
      if (message.to === String(second.email)) throw new Error("Simulated mail failure");
      return send(message);
    };
    try {
      await world().setup.cp.licensing.sendNotices({ now: at(-3) });
    } finally {
      mail.send = send;
    }
    await world().setup.cp.licensing.sendNotices({ now: at(-3) });
    expect(mailTo(owner.email)).toHaveLength(1);
    const [failed] = await database().query<{ details: Record<string, unknown> }>(
      "select details from core_platform.audit_log where org_id = $1 and action = 'license.notice_failed'",
      [org.id],
    );
    expect(failed?.details).toMatchObject({ kind: "expiring-7", recipients: 2, failed: 1 });
  });

  it("starts new notices for a renewal with a new end date", async () => {
    const { org, owner } = await orgWithGrant();
    await world().setup.cp.licensing.sendNotices({ now: at(-2) });
    await database().query("update core_platform.entitlements set expires_at = $2 where org_id = $1", [
      org.id,
      at(365),
    ]);
    await world().setup.cp.licensing.sendNotices({ now: at(365 - 20) });
    expect(mailTo(owner.email).map((mail) => mail.subject)).toEqual([
      expect.stringMatching(/ends in 7 days/),
      expect.stringMatching(/ends in 30 days/),
    ]);
  });

  it("audits each stage from expiring onward once, as a system event with the time it took effect (FR-027)", async () => {
    const { org } = await orgWithGrant();
    for (const days of [-30, -7, -1, 0, 0, 14, 44, 44]) await world().setup.cp.licensing.sendNotices({ now: at(days) });
    const audit = await stageAudit(org.id);
    expect(audit.map((row) => [row.details.stage, row.details.at, row.actor_type])).toEqual([
      ["expiring", at(-30).toISOString(), "system"],
      ["grace", END.toISOString(), "system"],
      ["read-only", at(14).toISOString(), "system"],
      ["locked", at(44).toISOString(), "system"],
    ]);
  });

  it("emails the org's owners, through teams too, in the console's brand, and no one else", async () => {
    const { org, owner, admin } = await orgWithGrant();
    const teamOwner = await make.user();
    await make.orgMember(org.id, teamOwner.id);
    const team = await make.team(org.id);
    await make.teamMember(team.id, org.id, teamOwner.id);
    await assign({ org: org.id, role: builtInRole("platform:org-owner"), team: team.id });
    await world().setup.cp.licensing.sendNotices({ now: at(-10) });
    expect(mailTo(owner.email)).toHaveLength(1);
    expect(mailTo(teamOwner.email)).toHaveLength(1);
    expect(mailTo(admin.email)).toHaveLength(0);
    const [message] = mailTo(owner.email);
    expect(message?.html).toContain("Test Console");
    expect(message?.links.some((link) => link.includes("/admin/general/license"))).toBe(true);
  });

  it("emails every org's owners for an installation key", async () => {
    const w = world();
    const first = await w.org();
    const second = await w.org();
    const ends = new Date(Date.now() + 5 * DAY_MS);
    await make.insert("licenses", {
      id: "0190d1a0-0000-7000-8000-0000000000aa",
      org_id: null,
      key: await w.keyFor(null, 5),
      license_id: "lic_inst",
      customer: "Example Corp",
      edition: "pro",
      starts_at: new Date(),
      ends_at: ends,
      claims: {},
    });
    try {
      await w.setup.cp.licensing.sendNotices();
      expect(mailTo(first.owner.email).length).toBeGreaterThan(0);
      expect(mailTo(second.owner.email).length).toBeGreaterThan(0);
    } finally {
      await database().query("delete from core_platform.licenses where org_id is null");
    }
  });
});
