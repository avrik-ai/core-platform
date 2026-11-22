# Theme tokens

The design system's colors, fonts, radius and spacing are CSS variables, defined on `:root` for light mode and on
`.dark` for dark mode. A product brands its console by overriding them in a brand file ([console.md](console.md),
section 5). The names match the upstream dashboard template's and [tweakcn](https://tweakcn.com)'s, so a tweakcn export
works as a brand file without changes.

## Tokens

| Group | Tokens |
| --- | --- |
| Surface | `--background`, `--foreground`, `--card`, `--card-foreground`, `--popover`, `--popover-foreground`, `--muted`, `--muted-foreground`, `--border`, `--input`, `--ring` |
| Action | `--primary`, `--primary-foreground`, `--secondary`, `--secondary-foreground`, `--accent`, `--accent-foreground`, `--destructive` |
| Status | `--success`, `--success-foreground`, `--warning`, `--warning-foreground`, `--overlay` |
| Chart | `--chart-1` to `--chart-5` |
| Sidebar | `--sidebar`, `--sidebar-foreground`, `--sidebar-primary`, `--sidebar-primary-foreground`, `--sidebar-accent`, `--sidebar-accent-foreground`, `--sidebar-border`, `--sidebar-ring` |
| Shape | `--radius` |
| Spacing | `--spacing`, Tailwind's scale; components use scale utilities such as `p-2` or `p-0.75` |
| Font | `--font-sans`, `--font-mono` |

Default values are in [`src/ui/styles/globals.css`](../src/ui/styles/globals.css). They follow the upstream dashboard
template's, with contrast fixes so every pair below passes, and add the status tokens. `--spacing` matches Tailwind's
default of `0.25rem`.

`--font-sans` and `--font-mono` default to a system stack when a product hasn't loaded a font.

## Required contrast

| Foreground | Background | Minimum |
| --- | --- | --- |
| `foreground` | `background` | 4.5 |
| `card-foreground` | `card` | 4.5 |
| `popover-foreground` | `popover` | 4.5 |
| `primary-foreground` | `primary` | 4.5 |
| `secondary-foreground` | `secondary` | 4.5 |
| `accent-foreground` | `accent` | 4.5 |
| `muted-foreground` | `background`, `card` and `muted` | 4.5 |
| `destructive` | `background` | 4.5 |
| `success-foreground` | `success` | 4.5 |
| `warning-foreground` | `warning` | 4.5 |
| `sidebar-foreground` | `sidebar` | 4.5 |
| `sidebar-primary-foreground` | `sidebar-primary` | 4.5 |
| `sidebar-accent-foreground` | `sidebar-accent` | 4.5 |
| `input` | `background` | 3 |
| `ring` | `background` | 3 |
| `chart-1` to `chart-5` | `card` | 3 |

The default brand passes every row in both light and dark mode; a test checks it. A custom brand that fails still
renders, and `core-platform brand check` reports the failure.

## `core-platform brand check <file>`

| Finding | Severity | Exit code |
| --- | --- | --- |
| Token name the platform doesn't define | Warning | 0 |
| Contrast pair below its minimum | Error | 1 |
| `--spacing` set by a brand, which changes the layout's density | Warning | 0 |
| tweakcn token the platform doesn't apply (`--shadow-*`, `--tracking-*`, `--font-serif`) | Info | 0 |
| File can't be parsed | Error | 2 |

`--allow-contrast-failures` reports failures but exits 0.

The check reads `:root` and `.dark` blocks, plus scoped forms such as `:root[data-brand="x"]` and
`.dark:root[data-brand="x"]`. A partial brand is evaluated over the platform defaults, which are bundled
into the CLI.

## Rules

- Components use token utilities only. `scripts/check-tokens.ts` fails the build on hex colors, raw
  palette classes such as `bg-red-500`, literal `white` or `black` classes, literal color functions,
  arbitrary fonts, and literal radius or spacing values, outside theme files. Allowed forms: hex in an
  attribute selector such as `[stroke='#ccc']`, values using `var(--radius` or `--spacing(`, and color
  functions derived from a token.
- A new token needs a default in both modes, so existing brands keep working.
