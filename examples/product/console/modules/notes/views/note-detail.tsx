"use client";

import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@avrik/core-platform/ui";

export function NoteDetail(props: {
  title: string;
  body: string;
  notebook: string;
  visibility: string;
  createdAt: string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="truncate">{props.title}</CardTitle>
        <CardDescription className="flex items-center gap-2">
          <span>{props.notebook}</span>
          <Badge variant="outline">{props.visibility}</Badge>
          <span className="tabular-nums">{props.createdAt}</span>
        </CardDescription>
      </CardHeader>
      <CardContent className="text-sm whitespace-pre-wrap">{props.body || "This note is empty."}</CardContent>
    </Card>
  );
}
