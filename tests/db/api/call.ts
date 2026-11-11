/**
 * Calls the versioned API and checks the answer against the route's description (feature 008, task T009, research
 * R8): a route without a description fails the test, a JSON success must match its response schema, and an error must
 * be an ErrorBody. Route tests call routes through this, so every description is exercised.
 */
import { z } from "zod";

import { isRawResponse, routeFor } from "../../../src/server/api/describe.ts";
import { errorBody } from "../../../src/server/api/errors.ts";
import { BASE_URL } from "../auth/helpers.ts";

type Auth = { apiHandler: Record<string, (request: Request) => Promise<Response>> };

export type CallOptions = { token?: string; json?: unknown; headers?: Record<string, string>; body?: BodyInit };

/** The checked response, and its parsed JSON when it has any. */
export type Called = { response: Response; status: number; body: unknown; text: string };

export async function apiCall(auth: Auth, method: string, path: string, options: CallOptions = {}): Promise<Called> {
  const request = new Request(`${BASE_URL}/api/core-platform/v1${path}`, {
    method,
    headers: {
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(options.json === undefined ? {} : { "content-type": "application/json" }),
      ...options.headers,
    },
    ...(options.body !== undefined
      ? { body: options.body }
      : options.json === undefined || method === "GET"
        ? {}
        : { body: JSON.stringify(options.json) }),
  });
  const handler = auth.apiHandler[method];
  if (!handler) throw new Error(`No handler for ${method}`);
  const response = await handler(request);
  const text = await response.clone().text();
  const isJson = (response.headers.get("content-type") ?? "").includes("application/json");
  const body = isJson && text ? JSON.parse(text) : undefined;

  const route = routeFor(auth, method, path);
  if (!route) throw new Error(`${method} ${path} isn't a served route`);
  if (!route.api) throw new Error(`${method} ${route.path} has no API description (feature 008, FR-025)`);
  if (response.status >= 400) {
    const parsed = errorBody.safeParse(body);
    if (!parsed.success) throw new Error(`${method} ${path} answered ${response.status} without an ErrorBody: ${text}`);
  } else {
    const expected = route.api.responses[response.status as 200];
    if (expected === undefined) {
      throw new Error(`${method} ${route.path} answered ${response.status}, which its description doesn't list`);
    }
    if (expected !== null && !isRawResponse(expected)) {
      const parsed = (expected as z.ZodType).safeParse(body);
      if (!parsed.success) {
        throw new Error(
          `${method} ${route.path} answered a body its description doesn't allow: ${z.prettifyError(parsed.error)}`,
        );
      }
    }
  }
  return { response, status: response.status, body, text };
}
