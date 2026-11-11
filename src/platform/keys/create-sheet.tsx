"use client";

import { type FormEvent, useState } from "react";

/**
 * Creating a service account (008 US1; FR-001, FR-001a): its name, description and what it belongs to, the whole org
 * (only for org-wide managers) or one App the person manages. It starts with no roles and no keys.
 */
import {
  Button,
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  NativeSelect,
  NativeSelectOption,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  Textarea,
} from "../../ui/index";
import { useDirectoryApi } from "../directory/api";
import { Problems } from "../directory/parts";
import { refusalOf } from "./parts";
import type { AppOption, ServiceAccount } from "./types";

export function CreateServiceAccountSheet(props: {
  canManageOrg: boolean;
  /** The Apps whose service accounts the person manages. */
  apps: AppOption[];
  apiBase?: string | undefined;
  onOpenChange: (open: boolean) => void;
  onCreated: (account: ServiceAccount) => void;
}) {
  const api = useDirectoryApi(props.apiBase);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [owner, setOwner] = useState(props.canManageOrg ? "" : (props.apps[0]?.id ?? ""));
  const [problems, setProblems] = useState<string[]>([]);
  const [pending, setPending] = useState(false);

  async function create(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setProblems([]);
    try {
      props.onCreated(
        await api<ServiceAccount>("/service-accounts", {
          json: { name: name.trim(), description: description.trim() || null, appId: owner || null },
        }),
      );
    } catch (error) {
      setProblems(refusalOf(error));
      setPending(false);
    }
  }

  return (
    <Sheet open onOpenChange={props.onOpenChange}>
      <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>New service account</SheetTitle>
          <SheetDescription>
            An identity for an agent, integration or pipeline, with its own roles and keys.
          </SheetDescription>
        </SheetHeader>
        <form onSubmit={create} className="flex flex-col gap-4 px-4 pb-4" noValidate>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="sa-name">Name</FieldLabel>
              <Input
                id="sa-name"
                required
                maxLength={200}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="sa-description">Description</FieldLabel>
              <Textarea
                id="sa-description"
                maxLength={1000}
                rows={3}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
              <FieldDescription>What uses it, and who to ask about it.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="sa-owner">Belongs to</FieldLabel>
              <NativeSelect id="sa-owner" value={owner} onChange={(event) => setOwner(event.target.value)}>
                {props.canManageOrg ? <NativeSelectOption value="">The whole org</NativeSelectOption> : null}
                {props.apps.map((app) => (
                  <NativeSelectOption key={app.id} value={app.id}>{`App ${app.name}`}</NativeSelectOption>
                ))}
              </NativeSelect>
              <FieldDescription>
                An App's service account gets roles and keys only in that App. This can't be changed later.
              </FieldDescription>
            </Field>
          </FieldGroup>
          <Problems title="The service account wasn't created" items={problems} />
          <SheetFooter className="flex-row justify-end p-0">
            <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || !name.trim() || (!props.canManageOrg && !owner)}>
              Create
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
