"use client";

import { type FormEvent, useState } from "react";

/**
 * The notes module's own App settings tab (feature 007, research R9), used instead of feature 005's generic form. Saving
 * still goes to the server, which validates against the module's schema.
 */
import type { ModuleSettingsTabProps } from "@avrik-ai/core-platform/platform";
import { Button, Field, FieldError, FieldGroup, FieldLabel, Input } from "@avrik-ai/core-platform/ui";

export function NotesSettingsTab({ values, canEdit, save }: ModuleSettingsTabProps) {
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const result = await save({
      defaultNotebook: String(form.get("defaultNotebook") ?? ""),
      retentionDays: Number(form.get("retentionDays")),
    });
    setSaved(result.ok);
    setProblems(result.ok ? {} : Object.fromEntries(result.fields.map((field) => [field.path, field.message])));
  }
  return (
    <form onSubmit={submit} data-testid="notes-settings-tab">
      <FieldGroup>
        <Field data-invalid={Boolean(problems.defaultNotebook)}>
          <FieldLabel htmlFor="notes-default-notebook">Default notebook</FieldLabel>
          <Input
            id="notes-default-notebook"
            name="defaultNotebook"
            defaultValue={String(values.defaultNotebook ?? "")}
            disabled={!canEdit}
            aria-invalid={Boolean(problems.defaultNotebook)}
          />
          {problems.defaultNotebook ? <FieldError>{problems.defaultNotebook}</FieldError> : null}
        </Field>
        <Field data-invalid={Boolean(problems.retentionDays)}>
          <FieldLabel htmlFor="notes-retention-days">Days to keep notes</FieldLabel>
          <Input
            id="notes-retention-days"
            name="retentionDays"
            type="number"
            defaultValue={String(values.retentionDays ?? "")}
            disabled={!canEdit}
            aria-invalid={Boolean(problems.retentionDays)}
          />
          {problems.retentionDays ? <FieldError>{problems.retentionDays}</FieldError> : null}
        </Field>
        {canEdit ? (
          <div className="flex items-center gap-3">
            <Button type="submit">Save</Button>
            {saved ? (
              <span role="status" className="text-muted-foreground text-sm">
                Saved
              </span>
            ) : null}
          </div>
        ) : null}
      </FieldGroup>
    </form>
  );
}
