/**
 * The page-pattern matcher (feature 007, research R7). Modules declare pages as data, served through one catch-all
 * route, so the console matches addresses itself. Patterns are literal segments, `[param]` and a final `[...rest]`.
 * Next.js's own matcher isn't public API, and `path-to-regexp` covers a much larger language (plan, Complexity Tracking).
 */

type Segment = { kind: "literal"; value: string } | { kind: "param"; name: string } | { kind: "rest"; name: string };

export type CompiledPattern = { source: string; segments: Segment[] };

const LITERAL = /^[a-z0-9][a-z0-9._-]*$/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export class PatternError extends Error {
  constructor(pattern: string, reason: string) {
    super(`The page pattern ${JSON.stringify(pattern)} ${reason}.`);
    this.name = "PatternError";
  }
}

export function compilePattern(source: string): CompiledPattern {
  if (source === "") throw new PatternError(source, "is empty");
  if (source.startsWith("/") || source.endsWith("/")) throw new PatternError(source, "must not start or end with /");
  const parts = source.split("/");
  const names = new Set<string>();
  const segments = parts.map((part, index): Segment => {
    const rest = /^\[\.\.\.(.*)\]$/.exec(part);
    const param = /^\[(.*)\]$/.exec(part);
    const name = rest?.[1] ?? param?.[1];
    if (name !== undefined) {
      if (!NAME.test(name)) throw new PatternError(source, `has a parameter without a valid name (${part})`);
      if (names.has(name)) throw new PatternError(source, `uses the parameter ${name} twice`);
      names.add(name);
      if (rest) {
        if (index !== parts.length - 1) throw new PatternError(source, "has [...rest] before its last segment");
        return { kind: "rest", name };
      }
      return { kind: "param", name };
    }
    if (!LITERAL.test(part)) {
      throw new PatternError(
        source,
        `has the segment ${JSON.stringify(part)}, which isn't lowercase letters, digits, '.', '-' or '_'`,
      );
    }
    return { kind: "literal", value: part };
  });
  return { source, segments };
}

export type PathParams = Record<string, string | string[]>;

function decode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** The pattern's params for these path segments (still encoded), or null when it doesn't match. */
export function matchPath(pattern: CompiledPattern, path: string[]): PathParams | null {
  const params: PathParams = {};
  const { segments } = pattern;
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index] as Segment;
    if (segment.kind === "rest") {
      const tail = path.slice(index).map(decode);
      if (tail.length === 0 || tail.some((value) => value === null)) return null;
      params[segment.name] = tail as string[];
      return params;
    }
    const part = path[index];
    if (part === undefined) return null;
    if (segment.kind === "literal") {
      if (part !== segment.value) return null;
      continue;
    }
    const value = decode(part);
    if (value === null) return null;
    params[segment.name] = value;
  }
  return path.length === segments.length ? params : null;
}

const RANK = { literal: 0, param: 1, rest: 2 } as const;
const shape = (pattern: CompiledPattern) =>
  pattern.segments.map((segment) => (segment.kind === "literal" ? `=${segment.value}` : segment.kind)).join("/");

/**
 * Whether two patterns are ambiguous: they match the same paths with nothing to choose between them. A literal beats a
 * param, and a param beats a rest segment, so `notes/new` and `notes/[id]` don't clash.
 */
export function patternsClash(a: CompiledPattern, b: CompiledPattern): boolean {
  return shape(a) === shape(b);
}

function compareSpecificity(a: CompiledPattern, b: CompiledPattern): number {
  const length = Math.max(a.segments.length, b.segments.length);
  for (let index = 0; index < length; index++) {
    const left = a.segments[index];
    const right = b.segments[index];
    if (!left || !right) return left ? -1 : 1;
    const difference = RANK[left.kind] - RANK[right.kind];
    if (difference !== 0) return difference;
  }
  return 0;
}

/** The most specific pattern matching the path, with its params. */
export function pickMatch<T extends CompiledPattern>(
  patterns: readonly T[],
  path: string[],
): { pattern: T; params: PathParams } | null {
  let best: { pattern: T; params: PathParams } | null = null;
  for (const pattern of patterns) {
    const params = matchPath(pattern, path);
    if (params && (!best || compareSpecificity(pattern, best.pattern) < 0)) best = { pattern, params };
  }
  return best;
}
