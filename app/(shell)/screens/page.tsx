import Link from "next/link";

import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@avrik-ai/core-platform/ui";

import { platformScreens, SCREEN_GROUPS } from "../../_data/screens";

export default function ScreensPage() {
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-xl leading-none">Platform screens</CardTitle>
          <CardDescription>
            Every planned screen. Three are mock-data previews; the rest arrive with the features listed.
          </CardDescription>
        </CardHeader>
      </Card>

      {SCREEN_GROUPS.map((group) => (
        <Card key={group}>
          <CardHeader>
            <CardTitle>{group}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y">
              {platformScreens
                .filter((screen) => screen.group === group)
                .map((screen) => (
                  <li
                    key={screen.id}
                    data-testid="screen-entry"
                    data-status={screen.status}
                    className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                  >
                    <div className="flex min-w-0 flex-col">
                      <span className="font-medium">{screen.title}</span>
                      <span className="text-muted-foreground font-mono text-xs">{screen.route}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-muted-foreground text-xs">Delivered by feature {screen.deliveredBy}</span>
                      {screen.previewPath ? (
                        <Button asChild size="xs" variant="outline">
                          <Link prefetch={false} href={screen.previewPath}>
                            Open preview
                          </Link>
                        </Button>
                      ) : (
                        <Badge variant="secondary">Unavailable</Badge>
                      )}
                    </div>
                  </li>
                ))}
            </ul>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
