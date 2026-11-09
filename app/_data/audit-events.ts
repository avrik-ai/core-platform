import { pick, REFERENCE_TIME, seededRandom } from "./seed";

export type AuditDecision = "Allow" | "Deny";

export type MockAuditEvent = {
  id: string;
  at: Date;
  actor: string;
  action: string;
  resource: string;
  decision: AuditDecision;
  determiningPolicy: string;
};

// Invented data, following the design doc's audit_log table. These aren't real people or credentials.
const ACTIONS = ["platform:user:manage", "platform:role:manage", "platform:audit:read", "insights:datasource:read"];
const RESOURCES = ["User::1024", "Role::app-123/analyst", "App::123", "DataSource::warehouse"];
const ALLOW_POLICIES = ["Org Admin: manage users", "Auditor: read audit log", "Analyst: read data sources"];
const DENY_POLICIES = ["No production deletes", "Default deny"];
const HOUR = 60 * 60 * 1000;

function createMockAuditEvents(count: number): MockAuditEvent[] {
  const random = seededRandom(20261102);
  return Array.from({ length: count }, (_, index) => {
    const decision: AuditDecision = random() < 0.82 ? "Allow" : "Deny";
    return {
      id: `event-${String(index + 1).padStart(5, "0")}`,
      at: new Date(REFERENCE_TIME - index * 2 * HOUR),
      actor: `user-${String(1 + Math.floor(random() * 500)).padStart(5, "0")}@example.com`,
      action: pick(random, ACTIONS),
      resource: pick(random, RESOURCES),
      decision,
      determiningPolicy: pick(random, decision === "Allow" ? ALLOW_POLICIES : DENY_POLICIES),
    };
  });
}

export const mockAuditEvents = createMockAuditEvents(2_000);
export const AUDIT_DECISIONS: readonly AuditDecision[] = ["Allow", "Deny"];
export const AUDIT_REFERENCE_TIME = REFERENCE_TIME;
