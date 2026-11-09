import { pick, REFERENCE_TIME, seededRandom } from "./seed";

export type UserStatus = "Active" | "Invited" | "Suspended";

export type MockUser = {
  id: string;
  name: string;
  email: string;
  role: string;
  status: UserStatus;
  team: string;
  lastActiveAt: Date;
};

// Invented names, built from ordinary words. These aren't real people or real credentials.
const FIRST = ["Ash", "Brook", "Cedar", "Dune", "Ember", "Fern", "Glen", "Haze", "Iris", "Juniper", "Kestrel", "Lark"];
const LAST = [
  "Alder",
  "Birch",
  "Cove",
  "Delta",
  "Fjord",
  "Grove",
  "Harbor",
  "Inlet",
  "Knoll",
  "Meadow",
  "Ridge",
  "Vale",
];
export const ROLES = ["Owner", "Admin", "Editor", "Viewer"] as const;
export const TEAMS = ["Core", "Data", "Growth", "Platform", "Support"] as const;
export const STATUSES: readonly UserStatus[] = ["Active", "Invited", "Suspended"];

const DAY = 24 * 60 * 60 * 1000;

export function createMockUsers(count: number): MockUser[] {
  const random = seededRandom(20261101);
  return Array.from({ length: count }, (_, index) => {
    const id = `user-${String(index + 1).padStart(5, "0")}`;
    return {
      id,
      name: `${pick(random, FIRST)} ${pick(random, LAST)}`,
      email: `${id}@example.com`,
      role: pick(random, ROLES),
      status: pick(random, STATUSES),
      team: pick(random, TEAMS),
      lastActiveAt: new Date(REFERENCE_TIME - Math.floor(random() * 180) * DAY),
    };
  });
}

/** 10,000 rows for SC-007. */
export const mockUsers = createMockUsers(10_000);
