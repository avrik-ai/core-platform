"use client";

import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Progress,
  Skeleton,
  Spinner,
  toast,
} from "@avrik-ai/core-platform/ui";
import { InboxIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";

import type { ExampleMap } from "../types";

export const feedbackExamples: ExampleMap = {
  "alert/Default": () => (
    <Alert className="max-w-md">
      <InfoIcon />
      <AlertTitle>Sync complete</AlertTitle>
      <AlertDescription>All cloud accounts are up to date.</AlertDescription>
      <AlertAction>
        <Button size="xs" variant="outline">
          View
        </Button>
      </AlertAction>
    </Alert>
  ),
  "alert/Destructive": () => (
    <Alert variant="destructive" className="max-w-md">
      <TriangleAlertIcon />
      <AlertTitle>Connection failed</AlertTitle>
      <AlertDescription>Check the role's external ID and try again.</AlertDescription>
    </Alert>
  ),
  "progress/Default": () => <Progress value={60} aria-label="Import progress" className="max-w-xs" />,
  "skeleton/Default": () => (
    <div className="flex max-w-xs flex-col gap-2">
      <Skeleton className="h-4 w-3/4" />
      <Skeleton className="h-4 w-1/2" />
    </div>
  ),
  "spinner/Default": () => <Spinner />,
  "sonner/Default": () => (
    <Button variant="outline" onClick={() => toast("Settings saved")}>
      Show toast
    </Button>
  ),
  "empty/Default": () => (
    <Empty className="max-w-md border">
      <EmptyHeader>
        <EmptyTitle>No Apps yet</EmptyTitle>
        <EmptyDescription>Create an App to start inviting your team.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button>Create App</Button>
      </EmptyContent>
    </Empty>
  ),
  "empty/Icon": () => (
    <Empty className="max-w-md border">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <InboxIcon />
        </EmptyMedia>
        <EmptyTitle>No results</EmptyTitle>
        <EmptyDescription>Try a different search.</EmptyDescription>
      </EmptyHeader>
    </Empty>
  ),
  "badge/Default": () => <Badge>Active</Badge>,
  "badge/Secondary": () => <Badge variant="secondary">Draft</Badge>,
  "badge/Destructive": () => <Badge variant="destructive">Failed</Badge>,
  "badge/Outline": () => <Badge variant="outline">Viewer</Badge>,
  "badge/Ghost": () => <Badge variant="ghost">Internal</Badge>,
  "badge/Link": () => <Badge variant="link">Docs</Badge>,
};
