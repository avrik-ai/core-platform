"use client";

import { type FormEvent, useState } from "react";

/**
 * The Apps screen (005 US2, FR-010): the org's Apps the person may see, and creating one with its modules. Modeled on
 * the playground's users screen. The list is checked on the server per App; the create button follows the page's
 * capability map.
 */
import { PlusIcon } from "lucide-react";

import {
  Badge,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Checkbox,
  DataTable,
  type DataTableColumn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  Label,
  Textarea,
} from "../../ui/index";
import { useAccess } from "../authz/access-provider";
import { useLoad } from "../authz/api";
import { allPages, type DirectoryScreenProps, messagesOf, useDirectoryApi } from "./api";
import { ListCapNote } from "./list-cap-note";
import { LoadError, Loading, Nothing, Problems } from "./parts";

export type AppRow = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  modules: string[];
  base: string;
};
type OrgModule = { moduleId: string; label: string; description: string; entitled: boolean };

export const slugFrom = (name: string) =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);

const settingsPath = (props: DirectoryScreenProps, app: { id: string; slug: string }) =>
  (props.paths?.appSettings ?? "/apps/{id}/settings")
    .replaceAll("{id}", encodeURIComponent(app.id))
    .replaceAll("{slug}", encodeURIComponent(app.slug));

function CreateAppDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  apiBase?: string;
  modules: OrgModule[];
  onCreated: (app: AppRow) => void;
}) {
  const api = useDirectoryApi(props.apiBase);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [description, setDescription] = useState("");
  const [modules, setModules] = useState<string[]>(props.modules.filter((m) => m.entitled).map((m) => m.moduleId));
  const [problems, setProblems] = useState<string[]>([]);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setProblems([]);
    try {
      const app = await api<AppRow>("/apps", {
        json: { name, slug, ...(description.trim() ? { description: description.trim() } : {}), modules },
      });
      props.onCreated(app);
    } catch (error) {
      setProblems(messagesOf(error));
      setPending(false);
    }
  }

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New App</DialogTitle>
          <DialogDescription>A workspace for a project or team. You'll be its App Admin.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="app-name">Name</FieldLabel>
              <Input
                id="app-name"
                required
                maxLength={200}
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  if (!slugEdited) setSlug(slugFrom(event.target.value));
                }}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="app-slug">Address</FieldLabel>
              <Input
                id="app-slug"
                required
                maxLength={63}
                value={slug}
                onChange={(event) => {
                  setSlugEdited(true);
                  setSlug(event.target.value);
                }}
              />
              <FieldDescription>Lowercase letters, digits and hyphens. Unique in the org.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="app-description">Description (optional)</FieldLabel>
              <Textarea
                id="app-description"
                rows={2}
                maxLength={1000}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </Field>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-medium">Modules</legend>
              {props.modules.length === 0 ? (
                <p className="text-muted-foreground text-sm">This console has no modules to turn on.</p>
              ) : null}
              {props.modules.map((module) => (
                <div key={module.moduleId} className="flex items-start gap-2">
                  <Checkbox
                    id={`app-module-${module.moduleId}`}
                    checked={modules.includes(module.moduleId)}
                    disabled={!module.entitled}
                    onCheckedChange={(checked) =>
                      setModules((current) =>
                        checked ? [...current, module.moduleId] : current.filter((id) => id !== module.moduleId),
                      )
                    }
                  />
                  <Label htmlFor={`app-module-${module.moduleId}`} className="flex flex-col items-start gap-0.5">
                    <span>{module.label}</span>
                    <span className="text-muted-foreground text-xs font-normal">
                      {module.entitled ? module.description : "Your org isn't licensed for this module."}
                    </span>
                  </Label>
                </div>
              ))}
            </fieldset>
          </FieldGroup>
          <Problems title="The App wasn't created" items={problems} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              Create App
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AppsScreen(props: DirectoryScreenProps = {}) {
  const api = useDirectoryApi(props.apiBase);
  const { can } = useAccess();
  const apps = useLoad(() => allPages<{ items: AppRow[]; next: string | null }>(api, "/apps"), []);
  const modules = useLoad(
    () =>
      can("platform:app:create")
        ? api<{ items: OrgModule[] }>("/org/modules").then((body) => body.items)
        : Promise.resolve([] as OrgModule[]),
    [],
  );
  const [creating, setCreating] = useState(false);
  const labels = new Map((modules.data ?? []).map((module) => [module.moduleId, module.label]));

  const columns: DataTableColumn<AppRow>[] = [
    {
      id: "name",
      header: "Name",
      accessor: (app) => app.name,
      cell: (app) => (
        <a className="font-medium underline-offset-4 hover:underline" href={settingsPath(props, app)}>
          {app.name}
        </a>
      ),
      sortable: true,
      hideable: false,
    },
    { id: "slug", header: "Address", accessor: (app) => app.slug },
    {
      id: "modules",
      header: "Modules",
      accessor: (app) => app.modules.length,
      cell: (app) =>
        app.modules.length === 0 ? (
          <span className="text-muted-foreground">None</span>
        ) : (
          <span className="flex flex-wrap gap-1">
            {app.modules.map((id) => (
              <Badge key={id} variant="secondary">
                {labels.get(id) ?? id}
              </Badge>
            ))}
          </span>
        ),
    },
  ];

  return (
    <Card>
      <CardHeader className="border-b has-data-[slot=card-action]:grid-cols-1 md:has-data-[slot=card-action]:grid-cols-[1fr_auto]">
        <CardTitle className="text-xl leading-none">Apps</CardTitle>
        <CardDescription className="max-w-sm leading-snug">
          Isolated workspaces in the org, each with its own members and modules.
        </CardDescription>
        <CardAction className="col-start-1 row-start-auto flex w-full flex-wrap items-center justify-start gap-2 justify-self-stretch md:col-start-2 md:row-span-2 md:row-start-1 md:w-auto md:flex-nowrap md:justify-end md:justify-self-end">
          {can("platform:app:create") ? (
            <Button size="sm" onClick={() => setCreating(true)} disabled={modules.status !== "ready"}>
              <PlusIcon data-icon="inline-start" />
              New App
            </Button>
          ) : null}
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {apps.status === "loading" && !apps.data ? <Loading label="Loading Apps" /> : null}
        {apps.status === "error" ? <LoadError message={apps.error ?? ""} onRetry={apps.reload} /> : null}
        {apps.data && apps.data.items.length === 0 ? (
          <Nothing title="No Apps yet">
            {can("platform:app:create") ? "Create one for a project or team." : "Ask an admin to add you to an App."}
          </Nothing>
        ) : null}
        {apps.data && apps.data.items.length > 0 ? (
          <DataTable
            caption="Apps"
            columns={columns}
            getRowId={(app) => app.id}
            rows={apps.data.items}
            emptyMessage="No Apps match."
          />
        ) : null}
        <ListCapNote truncated={apps.data?.truncated} what="Apps" />
      </CardContent>
      {creating && modules.data ? (
        <CreateAppDialog
          open={creating}
          onOpenChange={setCreating}
          {...(props.apiBase ? { apiBase: props.apiBase } : {})}
          modules={modules.data}
          onCreated={(app) => window.location.assign(settingsPath(props, app))}
        />
      ) : null}
    </Card>
  );
}
