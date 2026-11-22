import {
  BrandLogo,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@avrik-ai/core-platform/ui";

import { BrandName } from "./brand-name";

export default function HomePage() {
  return (
    <main className="p-4">
      <Card data-testid="card">
        <CardHeader>
          <BrandLogo />
          <BrandName />
          <CardTitle>Consumer fixture</CardTitle>
        </CardHeader>
        <CardContent className="flex gap-2">
          <Button data-testid="primary-action">Primary action</Button>
          <span data-testid="chart-swatch" className="bg-chart-1 size-4" />
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="outline" data-testid="tooltip-trigger">
                More
              </Button>
            </TooltipTrigger>
            <TooltipContent>Tooltip content</TooltipContent>
          </Tooltip>
        </CardContent>
      </Card>
    </main>
  );
}
