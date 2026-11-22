import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@avrik-ai/core-platform/ui";

export default function HomePage() {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl leading-none">core-platform playground</CardTitle>
        <CardDescription>Every component, widget and planned platform screen, with mock data only.</CardDescription>
      </CardHeader>
      <CardContent className="text-muted-foreground text-sm">Choose an item from the sidebar to view it.</CardContent>
    </Card>
  );
}
