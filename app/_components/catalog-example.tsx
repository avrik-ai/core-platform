"use client";

import { exampleRegistry } from "../_examples/registry";

/** Rendered on the client side of the boundary, because a server page can't read values from a client module. */
export function CatalogExample({ exampleKey }: { exampleKey: string }) {
  const Example = exampleRegistry[exampleKey];
  return Example ? <Example /> : <p className="text-destructive text-sm">Example missing.</p>;
}
