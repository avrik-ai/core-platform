"use client";

import { LIST_CAP } from "./api";

/** Under a list that stopped at LIST_CAP rows: says so, so nobody takes it for the whole list. */
export function ListCapNote({ truncated, what }: { truncated: boolean | undefined; what: string }) {
  if (!truncated) return null;
  return (
    <p className="text-muted-foreground text-xs" role="status">
      Showing the first {LIST_CAP.toLocaleString("en-US")} {what}.
    </p>
  );
}
