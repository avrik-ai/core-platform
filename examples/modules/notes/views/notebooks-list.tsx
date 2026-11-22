"use client";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@avrik-ai/core-platform/ui";

export function NotebooksList(props: { notebooks: { id: string; name: string; notes: number }[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Notebooks</CardTitle>
        <CardDescription>The notebooks in this App.</CardDescription>
      </CardHeader>
      <CardContent>
        {props.notebooks.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No notebooks</EmptyTitle>
              <EmptyDescription>Notebooks you can open appear here.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul className="divide-y">
            {props.notebooks.map((notebook) => (
              <li key={notebook.id} className="flex items-center justify-between py-2 text-sm">
                <span className="truncate font-medium">{notebook.name}</span>
                <span className="text-muted-foreground tabular-nums">{notebook.notes} notes</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
