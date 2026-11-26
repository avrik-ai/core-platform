/** The installation key, or a backend's secrets, can't be had: missing, unreadable or refused by the key service. */
import "server-only";

export class KeyUnavailableError extends Error {
  override name = "KeyUnavailableError";
}
