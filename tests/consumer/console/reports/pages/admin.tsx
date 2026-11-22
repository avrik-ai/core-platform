import type { ModuleAdminPageProps } from "@avrik-ai/core-platform/server";

export default async function ReportExports({ context }: ModuleAdminPageProps) {
  return <h1>Report exports for {context.org.name}</h1>;
}
