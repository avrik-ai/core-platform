import { notFound } from "next/navigation";

import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@avrik-ai/core-platform/ui";

import { CATEGORY_LABELS, catalog } from "../../../../src/ui/catalog/index";
import { CatalogExample } from "../../../_components/catalog-example";

export function generateStaticParams() {
  return catalog.map((entry) => ({ slug: entry.slug }));
}

export default async function CatalogEntryPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const entry = catalog.find((candidate) => candidate.slug === slug);
  if (!entry) notFound();

  return (
    <div className="flex flex-col gap-4" data-testid="catalog-entry" data-slug={entry.slug}>
      <Card>
        <CardHeader>
          <CardTitle className="text-xl leading-none">{entry.name}</CardTitle>
          <CardDescription>{entry.summary}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Badge variant="outline">{CATEGORY_LABELS[entry.category]}</Badge>
          <Badge variant="outline">{entry.kind}</Badge>
        </CardContent>
      </Card>

      {entry.examples.map((example) => (
        <Card key={example.title} data-testid="catalog-example" data-example={example.title}>
          <CardHeader>
            <CardTitle>{example.title}</CardTitle>
          </CardHeader>
          <CardContent>
            <CatalogExample exampleKey={`${entry.slug}/${example.title}`} />
          </CardContent>
        </Card>
      ))}

      {entry.options.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Options</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Description</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entry.options.map((option) => (
                  <TableRow key={option.name}>
                    <TableCell className="font-mono">{option.name}</TableCell>
                    <TableCell className="font-mono">{option.type}</TableCell>
                    <TableCell className="whitespace-normal">{option.description}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
