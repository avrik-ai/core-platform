/** The release job's product check (feature 008, task T059): the one-off tasks finish cleanly and in order. */
import { describe, expect, it } from "vitest";

import { checkTaskOrder, PRODUCT_TASKS } from "../../../scripts/ci-release.ts";

const task = (service: string, startedAt: number, finishedAt: number, exitCode = 0) => ({
  service,
  startedAt,
  finishedAt,
  exitCode,
});

describe("the product's one-off tasks", () => {
  it("run in the contract's order", () => {
    expect([...PRODUCT_TASKS]).toEqual(["platform-migrate", "product-migrate", "seed", "product-seed"]);
  });

  it("pass when each exits 0 after the previous one finished", () => {
    expect(
      checkTaskOrder([
        task("seed", 30, 40),
        task("platform-migrate", 0, 10),
        task("product-migrate", 10, 20),
        task("product-seed", 41, 50),
      ]),
    ).toBeNull();
  });

  it("fail when one is missing, failed, still running or started early", () => {
    expect(checkTaskOrder([task("platform-migrate", 0, 10)])).toBe("product-migrate didn't run");
    expect(
      checkTaskOrder([
        task("platform-migrate", 0, 10, 3),
        task("product-migrate", 10, 20),
        task("seed", 20, 30),
        task("product-seed", 30, 40),
      ]),
    ).toBe("platform-migrate exited 3");
    expect(
      checkTaskOrder([
        task("platform-migrate", 0, 10),
        task("product-migrate", 10, 20),
        task("seed", 20, 30, -1),
        task("product-seed", 30, 40),
      ]),
    ).toBe("seed exited -1");
    expect(
      checkTaskOrder([
        task("platform-migrate", 0, 10),
        task("product-migrate", 5, 20),
        task("seed", 20, 30),
        task("product-seed", 30, 40),
      ]),
    ).toBe("product-migrate started before platform-migrate finished");
  });
});
