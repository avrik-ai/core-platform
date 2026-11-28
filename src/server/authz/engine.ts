/**
 * The Cedar engine: cedar-wasm, loaded lazily on the server only (research R2), with preparsed policy slices in a
 * fixed pool of reused slots (R8). Every failure is a deny (FR-010, constitution Principle III).
 */
import "server-only";

type CedarUid = { type: string; id: string };
export type CedarEntity = {
  uid: CedarUid;
  attrs: Record<string, unknown>;
  parents: CedarUid[];
  tags?: Record<string, unknown>;
};
export type CedarRequest = {
  principal: CedarUid;
  action: CedarUid;
  resource: CedarUid;
  context: Record<string, unknown>;
  entities: CedarEntity[];
};
export type EngineDecision = { allowed: boolean; policies: string[]; errors: string[] };

type AuthorizationAnswer =
  | { type: "failure"; errors: { message: string }[] }
  | {
      type: "success";
      response: {
        decision: "allow" | "deny";
        diagnostics: { reason: string[]; errors: { policyId: string; error: { message: string } }[] };
      };
    };

type CedarWasm = {
  preparsePolicySet(
    id: string,
    policies: { staticPolicies: Record<string, string> },
  ): { type: string; errors?: { message: string }[] };
  statefulIsAuthorized(
    call: Omit<CedarRequest, "entities"> & { preparsedPolicySetId: string; entities: CedarEntity[] },
  ): AuthorizationAnswer;
  isAuthorized(call: CedarRequest & { policies: { staticPolicies: Record<string, string> } }): AuthorizationAnswer;
  validate(call: {
    schema: Record<string, unknown>;
    policies: { staticPolicies: Record<string, string> };
    validationSettings?: { mode: "strict" };
  }): {
    type: "success" | "failure";
    validationErrors?: { policyId: string; error: { message: string } }[];
    errors?: { message: string }[];
  };
  checkParseSchema(schema: Record<string, unknown>): { type: "success" | "failure"; errors?: { message: string }[] };
};

let loaded: CedarWasm | undefined;

/** Thrown when cedar-wasm can't be loaded, which in Next.js usually means a missing serverExternalPackages entry. */
export class CedarUnavailableError extends Error {
  constructor(cause: unknown) {
    super(
      'Authorization couldn\'t load @cedar-policy/cedar-wasm. Install it (exactly 4.14.0) and add "@cedar-policy/cedar-wasm" to serverExternalPackages in next.config (docs/authz.md).',
      { cause },
    );
    this.name = "CedarUnavailableError";
  }
}

/** For tests: make the next engine calls fail, to prove failures deny (FR-010). */
export const engineFaults = { failNext: 0 };

/**
 * Loads cedar-wasm on first use. A literal specifier, so Next.js file tracing copies the package into standalone
 * output; lazy, so products that only use authentication never load it, or need it installed.
 */
export async function loadCedar(): Promise<CedarWasm> {
  if (loaded) return loaded;
  try {
    // The package ships TypeScript source, and cedar-wasm is an optional peer: products that only use authentication
    // type-check this file without it installed. CedarWasm above types the parts used, so nothing here needs its types.
    // biome-ignore lint/suspicious/noTsIgnore: @ts-expect-error would fail wherever the optional peer is installed.
    // @ts-ignore TS2307 when the optional peer isn't installed.
    const module = (await import("@cedar-policy/cedar-wasm/nodejs")) as unknown as CedarWasm & { default?: CedarWasm };
    loaded = typeof module.statefulIsAuthorized === "function" ? module : (module.default as CedarWasm);
  } catch (error) {
    throw new CedarUnavailableError(error);
  }
  return loaded;
}

/** The loaded engine. Callers await loadCedar() first. */
export function cedar(): CedarWasm {
  if (!loaded) throw new Error("cedar-wasm isn't loaded yet: await loadCedar() first.");
  return loaded;
}

const SLOTS = new Map<string, { slot: string; used: number }>();
let slotCount = 64;
let tick = 0;
/**
 * The slot names' prefix, unique to this copy of the module. A Next.js server can load this module more than once (each
 * route handler and page bundle may hold its own copy) while sharing one cedar-wasm instance, whose slots are global by
 * name. Without a per-copy prefix, one copy's parse would replace policies another copy still maps to the same slot
 * name, giving wrong decisions until the process restarts (found by feature 007's console tests).
 */
const SLOT_PREFIX = `core-platform-slot-${Math.random().toString(36).slice(2, 10)}`;

export function configureSlots(count: number) {
  slotCount = Math.max(1, count);
}

/** The preparsed slot holding these policies, parsing them into the least recently used slot when needed. */
function slotFor(key: string, policies: Record<string, string>): string {
  const engine = cedar();
  const existing = SLOTS.get(key);
  if (existing) {
    existing.used = ++tick;
    return existing.slot;
  }
  let slot: string;
  if (SLOTS.size < slotCount) {
    // The first name no entry holds, not one from the count: after a parse below fails with the oldest entry already
    // evicted, the count names a slot that another entry still uses, and its checks would run against these policies.
    const taken = new Set([...SLOTS.values()].map((entry) => entry.slot));
    let index = 0;
    while (taken.has(`${SLOT_PREFIX}-${index}`)) index++;
    slot = `${SLOT_PREFIX}-${index}`;
  } else {
    const [oldestKey, oldest] = [...SLOTS.entries()].sort((a, b) => a[1].used - b[1].used)[0] as [
      string,
      { slot: string },
    ];
    SLOTS.delete(oldestKey);
    slot = oldest.slot;
  }
  const result = engine.preparsePolicySet(slot, { staticPolicies: policies });
  if (result.type !== "success") {
    throw new Error(`Policies couldn't be parsed: ${(result.errors ?? []).map((error) => error.message).join("; ")}`);
  }
  SLOTS.set(key, { slot, used: ++tick });
  return slot;
}

/**
 * Decides one request against a policy slice. `sliceKey` identifies the slice's content: the same key must always
 * mean the same policies. Never throws: any error is a deny with the error listed.
 */
export function decide(sliceKey: string, policies: Record<string, string>, request: CedarRequest): EngineDecision {
  try {
    if (engineFaults.failNext > 0) {
      engineFaults.failNext--;
      throw new Error("Injected engine failure");
    }
    const slot = slotFor(sliceKey, policies);
    const answer = cedar().statefulIsAuthorized({ ...request, preparsedPolicySetId: slot });
    if (answer.type !== "success") {
      return { allowed: false, policies: [], errors: answer.errors.map((error) => error.message) };
    }
    const { decision, diagnostics } = answer.response;
    return {
      allowed: decision === "allow",
      policies: [...diagnostics.reason].sort(),
      errors: diagnostics.errors.map((error) => `${error.policyId}: ${error.error.message}`),
    };
  } catch (error) {
    return { allowed: false, policies: [], errors: [error instanceof Error ? error.message : String(error)] };
  }
}

/** Validation errors for these policies against the schema, by policy id; empty when they're valid. */
export function validatePolicies(schema: Record<string, unknown>, policies: Record<string, string>): string[] {
  const result = cedar().validate({
    schema,
    policies: { staticPolicies: policies },
    validationSettings: { mode: "strict" },
  });
  if (result.type !== "success") return (result.errors ?? []).map((error) => error.message);
  return (result.validationErrors ?? []).map((error) => `${error.policyId}: ${error.error.message}`);
}

/** Problems with the combined schema itself, empty when Cedar accepts it. */
export function checkSchema(schema: Record<string, unknown>): string[] {
  const result = cedar().checkParseSchema(schema);
  return result.type === "success" ? [] : (result.errors ?? []).map((error) => error.message);
}
