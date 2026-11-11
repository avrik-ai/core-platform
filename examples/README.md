# Examples

Runnable examples for feature 007's module system and console shell, and the product starter. They're not part of the published package
(`package.json` publishes only `src`), and products don't import them.

| Folder | What it is |
| --- | --- |
| `console/` | The reference console: every file a product needs, with the `notes`, `reports` and `status` modules. `pnpm console` runs it on port 3200, and `docker compose up` on port 3000 |
| `standalone/` | The same `notes` module alone, to prove a module works unchanged standalone and in a host |
| `modules/notes/` | The full example module: navigation, pages, a dashboard, a settings tab, an Admin item, actions, resource types and its own `notes` schema |
| `modules/reports/` | A small paid module, for the entitlement gate |
| `modules/status/` | A tiny third module |
| `product/` | The starter a product repo copies: a console on the published package, a Go backend, and one `docker compose up` (feature 008, [docs/products.md](../docs/products.md)). It's its own project, with its own `package.json` and `go.mod` |

See [docs/console.md](../docs/console.md) for how to build a console.
