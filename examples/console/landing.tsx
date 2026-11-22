/** The reference console's landing page: the App home a signed-in person sees (feature 007, FR-026). */
import type { LandingPageProps } from "@avrik-ai/core-platform/server";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@avrik-ai/core-platform/ui";

export default async function Landing({ context }: LandingPageProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{context.app.name}</CardTitle>
        <CardDescription>
          The reference console's landing page for {context.org.name}. Each enabled module adds a dashboard tab above.
        </CardDescription>
      </CardHeader>
      <CardContent className="text-muted-foreground text-sm">
        Open a module from the sidebar, or press ⌘J to search.
      </CardContent>
    </Card>
  );
}
