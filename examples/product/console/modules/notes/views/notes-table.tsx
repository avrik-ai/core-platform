"use client";

import Link from "next/link";

/** The notes list. Presentational: the page loads and authorizes the rows, and the playground passes mock ones. */
import {
  Badge,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@avrik-ai/core-platform/ui";

export type NoteRow = { id: string; title: string; notebook: string; visibility: string; createdAt: string };

export function NotesTable(props: { notes: NoteRow[]; base: string; canCreate: boolean }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Notes</CardTitle>
        <CardDescription>Notes in this App that you can read.</CardDescription>
        {props.canCreate ? (
          <CardAction>
            <Button asChild size="sm">
              <Link prefetch={false} href={`${props.base}/new`}>
                New note
              </Link>
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent>
        {props.notes.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No notes yet</EmptyTitle>
              <EmptyDescription>
                {props.canCreate ? "Write the first note in this App." : "Notes you can read appear here."}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Title</TableHead>
                <TableHead>Notebook</TableHead>
                <TableHead>Visibility</TableHead>
                <TableHead className="text-right">Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {props.notes.map((note) => (
                <TableRow key={note.id}>
                  <TableCell className="max-w-80 truncate font-medium">
                    <Link
                      prefetch={false}
                      className="underline-offset-4 hover:underline"
                      href={`${props.base}/${note.id}`}
                    >
                      {note.title}
                    </Link>
                  </TableCell>
                  <TableCell>{note.notebook}</TableCell>
                  <TableCell>
                    <Badge variant="outline">{note.visibility}</Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground text-right tabular-nums">{note.createdAt}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
