/**
 * Mechanical, idempotent rewrites for files inherited from the upstream template. Inherited files are never
 * hand-edited: an upstream sync replaces them whole and then re-runs this script.
 *
 * Usage: node scripts/apply-ui-transforms.ts [directory]
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const CLASS_START = "(?<![\\w-])";

function classRule(from: string, to: string): [RegExp, string] {
  return [new RegExp(CLASS_START + from.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&"), "g"), to];
}

const RULES: [RegExp, string][] = [
  // The `@/` alias points at the consumer's own source once this code is in a package (research R2).
  [/"@\/components\/ui\/([\w-]+)"/g, '"./$1"'],
  [/"@\/hooks\/use-mobile"/g, '"../hooks/use-mobile"'],
  // Hard-coded colors, radius and spacing become tokens (research R10). Values match at the defaults.
  classRule("bg-black/10", "bg-overlay"),
  classRule("rounded-[2px]", "rounded-[calc(var(--radius)-8px)]"),
  classRule("rounded-[4px]", "rounded-[calc(var(--radius)-6px)]"),
  classRule("p-[3px]", "p-0.75"),
  classRule("py-[2px]", "py-0.5"),
  // Tailwind's scale utilities only accept multiples of 0.25, so `-ml-1.2` would generate nothing.
  classRule("ml-[-0.3rem]", "ml-[--spacing(-1.2)]"),
  classRule("mr-[-0.3rem]", "mr-[--spacing(-1.2)]"),
  classRule("ml-[-0.15rem]", "ml-[--spacing(-0.6)]"),
  classRule("mr-[-0.15rem]", "mr-[--spacing(-0.6)]"),
];

const FILE_RULES: Record<string, [RegExp, string][]> = {
  "slider.tsx": [
    classRule("bg-white", "bg-background"),
    // An aria-label on the root doesn't name the thumb, which is what assistive technology focuses.
    [
      /data-slot="slider-thumb"(?!\n\s*aria-label)/g,
      'data-slot="slider-thumb"\n          aria-label={props["aria-label"]}',
    ],
  ],
  // The viewport already has a focus ring, but it could never receive focus by keyboard.
  "scroll-area.tsx": [
    [/data-slot="scroll-area-viewport"(?!\n\s*tabIndex)/g, 'data-slot="scroll-area-viewport"\n        tabIndex={0}'],
  ],
  "combobox.tsx": [
    [/data-slot="combobox-trigger"(?!\n\s*aria-label)/g, 'data-slot="combobox-trigger"\n      aria-label="Open list"'],
    [/data-slot="combobox-clear"(?!\n\s*aria-label)/g, 'data-slot="combobox-clear"\n      aria-label="Clear"'],
  ],
  "trace.tsx": [[/text-muted-foreground\/70/g, "text-muted-foreground"]],
  // Consumers may compile package source with exactOptionalPropertyTypes (research R1).
  "calendar.tsx": [
    [/\{ locale\?: Partial<Locale> \}/g, "{ locale?: Partial<Locale> | undefined }"],
    // The default label says "28th" for a button showing "28", so voice control can't match it (WCAG 2.5.3).
    [
      /^( +)locale=\{locale\}\n(?! +labels=)/gm,
      '$1locale={locale}\n$1labels={{\n$1  labelDayButton: (date, modifiers, options) =>\n$1    `${modifiers.today ? "Today, " : ""}${date.toLocaleDateString(options?.locale?.code, { dateStyle: "long" })}${modifiers.selected ? ", selected" : ""}`,\n$1}}\n',
    ],
  ],
  "sonner.tsx": [[/theme as ToasterProps\["theme"\]/g, 'theme as NonNullable<ToasterProps["theme"]>']],
};

export function transformSource(source: string, fileName: string): string {
  const rules = [...RULES, ...(FILE_RULES[basename(fileName)] ?? [])];
  return rules.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), source);
}

function main(directory: string) {
  let changed = 0;
  for (const name of readdirSync(directory)) {
    if (!/\.tsx?$/.test(name)) continue;
    const path = join(directory, name);
    const before = readFileSync(path, "utf8");
    const after = transformSource(before, name);
    if (after !== before) {
      writeFileSync(path, after);
      changed++;
    }
  }
  console.log(`apply-ui-transforms: ${changed} file(s) changed in ${directory}`);
}

if (import.meta.main) main(process.argv[2] ?? "src/ui/components");
