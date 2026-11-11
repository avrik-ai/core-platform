import type { ModulePageProps } from "@avrik/core-platform/server";

import { StatusView } from "../views/lazy";

export default async function StatusPage({ context }: ModulePageProps) {
  return <StatusView app={context.app.name} />;
}
