// @vitest-environment node
/**
 * The engine keeps parsed policies in a fixed number of slots. A slice whose policies don't parse must never leave two
 * slices sharing a slot: the second would be decided against the first's policies.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type CedarRequest, configureSlots, decide, loadCedar } from "../../../src/server/authz/engine.ts";

const request: CedarRequest = {
  principal: { type: "User", id: "u" },
  action: { type: "Action", id: "read" },
  resource: { type: "Doc", id: "d" },
  context: {},
  entities: [],
};
const PERMIT = { p: "permit(principal, action, resource);" };
const NOTHING = { p: 'permit(principal, action, resource) when { principal == User::"someone-else" };' };

describe("the engine's policy slots", () => {
  beforeAll(async () => {
    await loadCedar();
    configureSlots(2);
  });
  afterAll(() => configureSlots(64));

  it("never shares a slot between two slices after one fails to parse", () => {
    expect(decide("slots:first", PERMIT, request).allowed).toBe(true);
    expect(decide("slots:denies", NOTHING, request).allowed).toBe(false);
    // Both slots are in use, so this evicts the oldest, then fails to parse.
    const bad = decide("slots:bad", { p: "this is not Cedar" }, request);
    expect(bad.allowed).toBe(false);
    expect(bad.errors.join(" ")).toContain("parsed");
    // The next new slice takes the free slot, not the one the denying slice still holds.
    expect(decide("slots:permits", PERMIT, request).allowed).toBe(true);
    expect(decide("slots:denies", NOTHING, request).allowed).toBe(false);
    expect(decide("slots:permits", PERMIT, request).allowed).toBe(true);
  });
});
