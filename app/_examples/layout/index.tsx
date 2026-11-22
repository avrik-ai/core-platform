"use client";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  AspectRatio,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DirectionProvider,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  ScrollArea,
  Separator,
} from "@avrik-ai/core-platform/ui";
import { ChevronRightIcon, FolderIcon } from "lucide-react";

import type { ExampleMap } from "../types";

const slides = ["First", "Second", "Third"];
const auditDays = Array.from({ length: 12 }, (_, index) => `Day ${index + 1}`);

function exampleItem(variant?: "default" | "outline" | "muted") {
  return (
    <Item {...(variant ? { variant } : {})} className="max-w-md">
      <ItemMedia variant="icon">
        <FolderIcon />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>Example App</ItemTitle>
        <ItemDescription>Three enabled modules</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button size="sm" variant="outline">
          Open
        </Button>
      </ItemActions>
    </Item>
  );
}

export const layoutExamples: ExampleMap = {
  "accordion/Default": () => (
    <Accordion type="single" collapsible className="max-w-md">
      <AccordionItem value="one">
        <AccordionTrigger>What is an App?</AccordionTrigger>
        <AccordionContent>An isolated workspace for a project or team.</AccordionContent>
      </AccordionItem>
      <AccordionItem value="two">
        <AccordionTrigger>Who can see it?</AccordionTrigger>
        <AccordionContent>Only the people and teams assigned to it.</AccordionContent>
      </AccordionItem>
    </Accordion>
  ),
  "aspect-ratio/Default": () => (
    <div className="w-64">
      <AspectRatio ratio={16 / 9} className="bg-muted flex items-center justify-center rounded-lg text-sm">
        16 by 9
      </AspectRatio>
    </div>
  ),
  "card/Default": () => (
    <Card className="max-w-md">
      <CardHeader>
        <CardTitle>Example App</CardTitle>
        <CardDescription>An isolated workspace.</CardDescription>
        <CardAction>
          <Button size="sm" variant="outline">
            Edit
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="text-sm">Three enabled modules and twelve members.</CardContent>
      <CardFooter className="text-muted-foreground text-sm">Updated today</CardFooter>
    </Card>
  ),
  "carousel/Default": () => (
    <Carousel className="mx-12 max-w-xs">
      <CarouselContent>
        {slides.map((slide) => (
          <CarouselItem key={slide}>
            <div className="bg-muted flex h-24 items-center justify-center rounded-lg text-sm">{slide}</div>
          </CarouselItem>
        ))}
      </CarouselContent>
      <CarouselPrevious />
      <CarouselNext />
    </Carousel>
  ),
  "collapsible/Default": () => (
    <Collapsible className="group/example max-w-md">
      <CollapsibleTrigger asChild>
        <Button variant="ghost">
          <ChevronRightIcon
            data-icon="inline-start"
            className="transition-transform group-data-[state=open]/example:rotate-90"
          />
          Advanced settings
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="p-2 text-sm">Retention and export options.</CollapsibleContent>
    </Collapsible>
  ),
  "resizable/Default": () => (
    <ResizablePanelGroup orientation="horizontal" className="h-32 max-w-md rounded-lg border">
      <ResizablePanel defaultSize={40}>
        <div className="flex h-full items-center justify-center text-sm">Navigation</div>
      </ResizablePanel>
      <ResizableHandle withHandle aria-label="Resize panels" />
      <ResizablePanel defaultSize={60}>
        <div className="flex h-full items-center justify-center text-sm">Content</div>
      </ResizablePanel>
    </ResizablePanelGroup>
  ),
  "scroll-area/Default": () => (
    <ScrollArea className="h-32 max-w-xs rounded-lg border">
      <div className="p-3 text-sm">
        {auditDays.map((day) => (
          <div key={day} className="py-1">
            {day}
          </div>
        ))}
      </div>
    </ScrollArea>
  ),
  "separator/Default": () => (
    <div className="max-w-xs text-sm">
      <p>Profile</p>
      <Separator className="my-2" />
      <p>Preferences</p>
    </div>
  ),
  "item/Default": () => exampleItem(),
  "item/Outline": () => exampleItem("outline"),
  "item/Muted": () => exampleItem("muted"),
  "direction/Default": () => (
    <DirectionProvider dir="ltr">
      <p className="text-sm">Components inside this provider use left-to-right behavior.</p>
    </DirectionProvider>
  ),
};
