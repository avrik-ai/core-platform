import { v7 } from "uuid";

/** A new UUIDv7. Every insert into a platform table needs one (research R3). */
export function newId(): string {
  return v7();
}
