/** Admin › Notes › Retention: an org-level page. The console checked `notes:retention:manage` at the org. */
import type { ModuleAdminPageProps } from "@avrik-ai/core-platform/server";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@avrik-ai/core-platform/ui";

export default async function RetentionPage({ context }: ModuleAdminPageProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Notes retention</CardTitle>
        <CardDescription>How long {context.org.name} keeps notes.</CardDescription>
      </CardHeader>
      <CardContent className="text-muted-foreground text-sm">
        Each App sets its own retention in Settings › Notes. This page is the module's example Admin item.
      </CardContent>
    </Card>
  );
}
