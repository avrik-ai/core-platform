// @vitest-environment node
/** What reaches the log about an error: never the values bound to a failed database query. */
import { describe, expect, it } from "vitest";

import { describeError } from "../../../src/server/shared/log-error.ts";

describe("describeError", () => {
  it("keeps an ordinary error's message", () => {
    expect(describeError(new Error("connection refused"))).toBe("connection refused");
    expect(describeError("plain text")).toBe("plain text");
    expect(describeError({ secret: "x" })).toBe("an error that wasn't an Error");
  });

  it("drops a failed query's statement and values, keeping the database's code and constraint", () => {
    const cause = Object.assign(new Error('duplicate key value violates unique constraint "users_email_key"'), {
      code: "23505",
      constraint: "users_email_key",
      detail: "Key (email)=(ada@example.com) already exists.",
    });
    const failed = new Error(
      'Failed query: insert into "sessions" ("token", "user_id") values ($1, $2)\nparams: session-token-value,ada@example.com',
      { cause },
    );
    const logged = describeError(failed);
    expect(logged).toBe(
      'a database query failed (code 23505, constraint users_email_key, duplicate key value violates unique constraint "users_email_key")',
    );
    for (const secret of ["session-token-value", "ada@example.com", "insert into"])
      expect(logged).not.toContain(secret);
    // With no cause, and as a bare string.
    expect(describeError(new Error("Failed query: select 1\nparams: secret"))).toBe("a database query failed");
    expect(describeError("Failed query: select 1\nparams: secret")).toBe("a database query failed");
  });
});
