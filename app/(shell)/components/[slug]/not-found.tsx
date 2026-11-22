import { Card, CardDescription, CardHeader, CardTitle } from "@avrik-ai/core-platform/ui";

export default function CatalogEntryNotFound() {
  return (
    <Card data-testid="catalog-not-found">
      <CardHeader>
        <CardTitle className="text-xl leading-none">Component not found</CardTitle>
        <CardDescription>This component isn't in the catalog. Choose one from the sidebar.</CardDescription>
      </CardHeader>
    </Card>
  );
}
