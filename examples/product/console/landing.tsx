/** The App home a signed-in person sees (docs/console.md). */
import type { LandingPageProps } from "@avrik/core-platform/server";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@avrik/core-platform/ui";

export default async function Landing({ context }: LandingPageProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{context.app.name}</CardTitle>
        <CardDescription>
          {context.org.name}'s home in Example Product. Each enabled module adds a dashboard tab above.
        </CardDescription>
      </CardHeader>
      <CardContent className="text-muted-foreground text-sm">
        Open Notes from the sidebar, or press ⌘J to search.
      </CardContent>
    </Card>
  );
}
