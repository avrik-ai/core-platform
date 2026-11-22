"use client";

import {
  Button,
  ButtonGroup,
  ButtonGroupSeparator,
  ButtonGroupText,
  Toggle,
  ToggleGroup,
  ToggleGroupItem,
} from "@avrik-ai/core-platform/ui";
import { BoldIcon, ItalicIcon, MailIcon, PlusIcon, UnderlineIcon } from "lucide-react";

import type { ExampleMap } from "../types";

export const actionsExamples: ExampleMap = {
  "button/Default": () => <Button>Save changes</Button>,
  "button/Outline": () => <Button variant="outline">Export</Button>,
  "button/Secondary": () => <Button variant="secondary">Duplicate</Button>,
  "button/Ghost": () => <Button variant="ghost">Dismiss</Button>,
  "button/Destructive": () => <Button variant="destructive">Delete</Button>,
  "button/Link": () => <Button variant="link">View details</Button>,
  "button/Sizes": () => (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="xs">Extra small</Button>
      <Button size="sm">Small</Button>
      <Button>Default</Button>
      <Button size="lg">Large</Button>
      <Button size="icon" aria-label="Add">
        <PlusIcon />
      </Button>
    </div>
  ),
  "button/With icon": () => (
    <Button>
      <MailIcon data-icon="inline-start" />
      Send invite
    </Button>
  ),
  "button/Disabled": () => <Button disabled>Unavailable</Button>,
  "button-group/Default": () => (
    <ButtonGroup>
      <Button variant="outline">Previous</Button>
      <ButtonGroupSeparator />
      <Button variant="outline">Next</Button>
      <ButtonGroupText>Page 1</ButtonGroupText>
    </ButtonGroup>
  ),
  "button-group/Vertical": () => (
    <ButtonGroup orientation="vertical">
      <Button variant="outline">Top</Button>
      <Button variant="outline">Middle</Button>
      <Button variant="outline">Bottom</Button>
    </ButtonGroup>
  ),
  "toggle/Default": () => (
    <Toggle aria-label="Bold">
      <BoldIcon />
    </Toggle>
  ),
  "toggle/Outline": () => (
    <Toggle variant="outline" aria-label="Italic">
      <ItalicIcon />
    </Toggle>
  ),
  "toggle-group/Default": () => (
    <ToggleGroup type="multiple" aria-label="Text style">
      <ToggleGroupItem value="bold" aria-label="Bold">
        <BoldIcon />
      </ToggleGroupItem>
      <ToggleGroupItem value="italic" aria-label="Italic">
        <ItalicIcon />
      </ToggleGroupItem>
      <ToggleGroupItem value="underline" aria-label="Underline">
        <UnderlineIcon />
      </ToggleGroupItem>
    </ToggleGroup>
  ),
};
