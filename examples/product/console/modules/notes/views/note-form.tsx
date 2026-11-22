"use client";

import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Field,
  FieldGroup,
  FieldLabel,
  Input,
  NativeSelect,
  NativeSelectOption,
  Textarea,
} from "@avrik-ai/core-platform/ui";

export function NoteForm(props: {
  action: (formData: FormData) => Promise<void>;
  appId: string;
  base: string;
  notebooks: { id: string; name: string }[];
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>New note</CardTitle>
      </CardHeader>
      <CardContent>
        <form action={props.action}>
          <input type="hidden" name="appId" value={props.appId} />
          <input type="hidden" name="base" value={props.base} />
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="note-title">Title</FieldLabel>
              <Input id="note-title" name="title" required maxLength={200} />
            </Field>
            <Field>
              <FieldLabel htmlFor="note-notebook">Notebook</FieldLabel>
              <NativeSelect id="note-notebook" name="notebookId" required>
                {props.notebooks.map((notebook) => (
                  <NativeSelectOption key={notebook.id} value={notebook.id}>
                    {notebook.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="note-visibility">Visibility</FieldLabel>
              <NativeSelect id="note-visibility" name="visibility" defaultValue="shared">
                <NativeSelectOption value="shared">Shared</NativeSelectOption>
                <NativeSelectOption value="private">Private</NativeSelectOption>
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor="note-body">Note</FieldLabel>
              <Textarea id="note-body" name="body" rows={6} maxLength={10000} />
            </Field>
            <div>
              <Button type="submit" disabled={props.notebooks.length === 0}>
                Save note
              </Button>
            </div>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}
