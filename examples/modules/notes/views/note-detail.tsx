"use client";

import { useState, useTransition } from "react";

import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@avrik-ai/core-platform/ui";

import { exportNoteAction } from "../actions";

export function NoteDetail(props: {
  appId: string;
  noteId: string;
  title: string;
  body: string;
  notebook: string;
  visibility: string;
  createdAt: string;
}) {
  const [pending, startTransition] = useTransition();
  const [failed, setFailed] = useState(false);
  // The server action records the export in the audit log, then returns the text to save.
  const download = () =>
    startTransition(async () => {
      setFailed(false);
      try {
        const note = await exportNoteAction(props.appId, props.noteId);
        const link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob([note.body], { type: "text/plain;charset=utf-8" }));
        link.download = `${note.title}.txt`;
        link.click();
        URL.revokeObjectURL(link.href);
      } catch {
        setFailed(true);
      }
    });
  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-2">
          <CardTitle className="truncate">{props.title}</CardTitle>
          <Button size="sm" variant="outline" onClick={download} disabled={pending}>
            Export
          </Button>
        </div>
        <CardDescription className="flex items-center gap-2">
          <span>{props.notebook}</span>
          <Badge variant="outline">{props.visibility}</Badge>
          <span className="tabular-nums">{props.createdAt}</span>
        </CardDescription>
      </CardHeader>
      <CardContent className="text-sm whitespace-pre-wrap">
        {failed ? (
          <p role="alert" className="text-destructive mb-2">
            The note couldn't be exported. Try again.
          </p>
        ) : null}
        {props.body || "This note is empty."}
      </CardContent>
    </Card>
  );
}
