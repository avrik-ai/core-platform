# Components

Generated from the catalog by `scripts/generate-components-doc.ts`. Do not edit by hand.

Everything here is imported from `@avrik-ai/core-platform/ui`. See the README for setup.

## Actions

### Button

Triggers an action or submits a form.

Exports: `Button`, `buttonVariants`

Variants: `default`, `outline`, `secondary`, `ghost`, `destructive`, `link`

| Option | Type | Description |
| --- | --- | --- |
| `variant` | `"default" \| "outline" \| "secondary" \| "ghost" \| "destructive" \| "link"` | Visual emphasis. |
| `size` | `"default" \| "xs" \| "sm" \| "lg" \| "icon" \| "icon-xs" \| "icon-sm" \| "icon-lg"` | Control size. The default is 32 px tall. |
| `asChild` | `boolean` | Render into the child element instead of a new one. |

```tsx
() => <Button>Save changes</Button>
```

### Button group

Joins related buttons into one control.

Exports: `ButtonGroup`, `ButtonGroupSeparator`, `ButtonGroupText`, `buttonGroupVariants`

| Option | Type | Description |
| --- | --- | --- |
| `orientation` | `"horizontal" \| "vertical"` | Layout direction. |

```tsx
() => (
    <ButtonGroup>
      <Button variant="outline">Previous</Button>
      <ButtonGroupSeparator />
      <Button variant="outline">Next</Button>
      <ButtonGroupText>Page 1</ButtonGroupText>
    </ButtonGroup>
  )
```

### Toggle

A button that stays on or off.

Exports: `Toggle`, `toggleVariants`

Variants: `default`, `outline`

| Option | Type | Description |
| --- | --- | --- |
| `variant` | `"default" \| "outline"` | Visual style. |
| `size` | `"default" \| "sm" \| "lg"` | Control size. |
| `pressed` | `boolean` | Controlled on or off state. |

```tsx
() => (
    <Toggle aria-label="Bold">
      <BoldIcon />
    </Toggle>
  )
```

### Toggle group

A set of toggles with single or multiple selection.

Exports: `ToggleGroup`, `ToggleGroupItem`

| Option | Type | Description |
| --- | --- | --- |
| `type` | `"single" \| "multiple"` | How many items can be on. |
| `value` | `string \| string[]` | Controlled selection. |

```tsx
() => (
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
  )
```

## Forms and inputs

### Input

A single-line text field.

Exports: `Input`

| Option | Type | Description |
| --- | --- | --- |
| `type` | `string` | HTML input type. |
| `disabled` | `boolean` | Prevents editing. |

```tsx
() => <Input aria-label="Workspace name" placeholder="Workspace name" className="max-w-xs" />
```

### Input group

An input joined with icons, text or buttons.

Exports: `InputGroup`, `InputGroupAddon`, `InputGroupButton`, `InputGroupText`, `InputGroupInput`, `InputGroupTextarea`

| Option | Type | Description |
| --- | --- | --- |
| `align` | `"inline-start" \| "inline-end" \| "block-start" \| "block-end"` | Where an addon sits, set on InputGroupAddon. |

```tsx
() => (
    <InputGroup className="max-w-xs">
      <InputGroupAddon>
        <SearchIcon />
      </InputGroupAddon>
      <InputGroupInput aria-label="Search" placeholder="Search" />
      <InputGroupAddon align="inline-end">
        <InputGroupText>12 results</InputGroupText>
        <InputGroupButton>Clear</InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  )
```

### One-time code input

Separate slots for entering a one-time code.

Exports: `InputOTP`, `InputOTPGroup`, `InputOTPSlot`, `InputOTPSeparator`

| Option | Type | Description |
| --- | --- | --- |
| `maxLength` | `number` | Number of characters. |
| `onComplete` | `() => void` | Called when every slot is filled. |

```tsx
() => (
    <InputOTP maxLength={6} aria-label="One-time code">
      <InputOTPGroup>
        <InputOTPSlot index={0} />
        <InputOTPSlot index={1} />
        <InputOTPSlot index={2} />
      </InputOTPGroup>
      <InputOTPSeparator />
      <InputOTPGroup>
        <InputOTPSlot index={3} />
        <InputOTPSlot index={4} />
        <InputOTPSlot index={5} />
      </InputOTPGroup>
    </InputOTP>
  )
```

### Textarea

A multi-line text field.

Exports: `Textarea`

| Option | Type | Description |
| --- | --- | --- |
| `rows` | `number` | Visible lines. |

```tsx
() => <Textarea aria-label="Description" placeholder="Describe this App" className="max-w-md" />
```

### Native select

A browser select element with platform styling.

Exports: `NativeSelect`, `NativeSelectOptGroup`, `NativeSelectOption`

| Option | Type | Description |
| --- | --- | --- |
| `size` | `"default" \| "sm"` | Control size. |

```tsx
() => (
    <NativeSelect aria-label="Region">
      {regions.map((region) => (
        <NativeSelectOption key={region} value={region}>
          {region}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  )
```

### Select

A styled list for choosing one option.

Exports: `Select`, `SelectContent`, `SelectGroup`, `SelectItem`, `SelectLabel`, `SelectScrollDownButton`, `SelectScrollUpButton`, `SelectSeparator`, `SelectTrigger`, `SelectValue`

| Option | Type | Description |
| --- | --- | --- |
| `value` | `string` | Controlled selection. |
| `onValueChange` | `(value: string) => void` | Called when the selection changes. |

```tsx
() => (
    <Select>
      <SelectTrigger className="w-56" aria-label="Region">
        <SelectValue placeholder="Choose a region" />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectLabel>Regions</SelectLabel>
          {regions.map((region) => (
            <SelectItem key={region} value={region}>
              {region}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
```

### Combobox

A searchable list for choosing an option.

Exports: `Combobox`, `ComboboxInput`, `ComboboxContent`, `ComboboxList`, `ComboboxItem`, `ComboboxGroup`, `ComboboxLabel`, `ComboboxCollection`, `ComboboxEmpty`, `ComboboxSeparator`, `ComboboxChips`, `ComboboxChip`, `ComboboxChipsInput`, `ComboboxTrigger`, `ComboboxValue`, `useComboboxAnchor`

| Option | Type | Description |
| --- | --- | --- |
| `items` | `readonly unknown[]` | Options to filter and show. |
| `value` | `unknown` | Controlled selection. |

```tsx
() => (
    <Combobox items={regions}>
      <ComboboxInput aria-label="Region" placeholder="Search regions" className="w-56" />
      <ComboboxContent>
        <ComboboxEmpty>No regions found.</ComboboxEmpty>
        <ComboboxList>
          {(region: string) => (
            <ComboboxItem key={region} value={region}>
              {region}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
```

### Checkbox

Selects or clears a single option.

Exports: `Checkbox`

| Option | Type | Description |
| --- | --- | --- |
| `checked` | `boolean \| "indeterminate"` | Controlled state. |
| `onCheckedChange` | `(checked) => void` | Called when the state changes. |

```tsx
() => (
    <div className="flex items-center gap-2">
      <Checkbox id="example-terms" defaultChecked />
      <Label htmlFor="example-terms">Send weekly summary</Label>
    </div>
  )
```

### Radio group

Chooses one option from a visible set.

Exports: `RadioGroup`, `RadioGroupItem`

| Option | Type | Description |
| --- | --- | --- |
| `value` | `string` | Controlled selection. |
| `onValueChange` | `(value: string) => void` | Called when the selection changes. |

```tsx
() => (
    <RadioGroup defaultValue="viewer" aria-label="Role">
      <div className="flex items-center gap-2">
        <RadioGroupItem value="viewer" id="example-viewer" />
        <Label htmlFor="example-viewer">Viewer</Label>
      </div>
      <div className="flex items-center gap-2">
        <RadioGroupItem value="editor" id="example-editor" />
        <Label htmlFor="example-editor">Editor</Label>
      </div>
    </RadioGroup>
  )
```

### Switch

Turns a setting on or off.

Exports: `Switch`

| Option | Type | Description |
| --- | --- | --- |
| `checked` | `boolean` | Controlled state. |
| `size` | `"default" \| "sm"` | Control size. |

```tsx
() => (
    <div className="flex items-center gap-2">
      <Switch id="example-switch" defaultChecked />
      <Label htmlFor="example-switch">Enable notifications</Label>
    </div>
  )
```

### Slider

Chooses a value or range along a track.

Exports: `Slider`

| Option | Type | Description |
| --- | --- | --- |
| `value` | `number[]` | Controlled values. |
| `min` | `number` | Lowest value. |
| `max` | `number` | Highest value. |

```tsx
() => <Slider defaultValue={[40]} max={100} step={1} aria-label="Retention" className="max-w-xs" />
```

### Label

Names a form control.

Exports: `Label`

| Option | Type | Description |
| --- | --- | --- |
| `htmlFor` | `string` | The id of the control it names. |

```tsx
() => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="example-label">Display name</Label>
      <Input id="example-label" className="max-w-xs" />
    </div>
  )
```

### Field

Groups a control with its label, description and error.

Exports: `Field`, `FieldLabel`, `FieldDescription`, `FieldError`, `FieldGroup`, `FieldLegend`, `FieldSeparator`, `FieldSet`, `FieldContent`, `FieldTitle`

| Option | Type | Description |
| --- | --- | --- |
| `orientation` | `"vertical" \| "horizontal" \| "responsive"` | How the parts are arranged. |
| `data-invalid` | `boolean` | Shows the invalid state. |

```tsx
() => (
    <FieldGroup className="max-w-sm">
      <Field>
        <FieldLabel htmlFor="example-field">Email address</FieldLabel>
        <Input id="example-field" type="email" placeholder="name@example.com" />
        <FieldDescription>Used for sign-in and notices.</FieldDescription>
      </Field>
    </FieldGroup>
  )
```

### Calendar

A month grid for choosing dates.

Exports: `Calendar`, `CalendarDayButton`

| Option | Type | Description |
| --- | --- | --- |
| `mode` | `"single" \| "multiple" \| "range"` | Selection type. |
| `selected` | `Date \| Date[] \| DateRange` | Controlled selection. |

```tsx
() => (
    <Calendar
      mode="single"
      defaultMonth={new Date(Date.UTC(2026, 0, 15))}
      timeZone="UTC"
      className="rounded-lg border"
    />
  )
```

### Date range filter

Chooses a date range, with optional presets, to use alongside charts and tables.

Exports: `DateRangeFilter`

| Option | Type | Description |
| --- | --- | --- |
| `value` | `{ from: Date; to?: Date }` | Controlled range. |
| `onChange` | `(value) => void` | Called when the range changes. |
| `presets` | `{ label: string; range: { from: Date; to: Date } }[]` | Quick choices. |
| `labels` | `Partial<WidgetLabels>` | Replaces built-in text. |

```tsx
() => <DateRangeFilter />
```

## Navigation

### Breadcrumb

Shows where a page sits in the hierarchy.

Exports: `Breadcrumb`, `BreadcrumbList`, `BreadcrumbItem`, `BreadcrumbLink`, `BreadcrumbPage`, `BreadcrumbSeparator`, `BreadcrumbEllipsis`

| Option | Type | Description |
| --- | --- | --- |
| `children` | `ReactNode` | Content to display. |

```tsx
() => (
    <Breadcrumb>
      <BreadcrumbList>
        <BreadcrumbItem>
          <BreadcrumbLink href="#">Admin</BreadcrumbLink>
        </BreadcrumbItem>
        <BreadcrumbSeparator />
        <BreadcrumbItem>
          <BreadcrumbLink href="#">Security</BreadcrumbLink>
        </BreadcrumbItem>
        <BreadcrumbSeparator />
        <BreadcrumbItem>
          <BreadcrumbPage>Roles</BreadcrumbPage>
        </BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  )
```

### Menubar

A row of application menus.

Exports: `Menubar`, `MenubarPortal`, `MenubarMenu`, `MenubarTrigger`, `MenubarContent`, `MenubarGroup`, `MenubarSeparator`, `MenubarLabel`, `MenubarItem`, `MenubarShortcut`, `MenubarCheckboxItem`, `MenubarRadioGroup`, `MenubarRadioItem`, `MenubarSub`, `MenubarSubTrigger`, `MenubarSubContent`

| Option | Type | Description |
| --- | --- | --- |
| `children` | `ReactNode` | Content to display. |

```tsx
() => (
    <Menubar className="w-fit">
      <MenubarMenu>
        <MenubarTrigger>File</MenubarTrigger>
        <MenubarContent>
          <MenubarItem>New App</MenubarItem>
          <MenubarItem>Duplicate</MenubarItem>
          <MenubarSeparator />
          <MenubarItem variant="destructive">Delete</MenubarItem>
        </MenubarContent>
      </MenubarMenu>
      <MenubarMenu>
        <MenubarTrigger>View</MenubarTrigger>
        <MenubarContent>
          <MenubarItem>Compact</MenubarItem>
          <MenubarItem>Comfortable</MenubarItem>
        </MenubarContent>
      </MenubarMenu>
    </Menubar>
  )
```

### Navigation menu

Site links with optional panels.

Exports: `NavigationMenu`, `NavigationMenuList`, `NavigationMenuItem`, `NavigationMenuContent`, `NavigationMenuTrigger`, `NavigationMenuLink`, `NavigationMenuIndicator`, `NavigationMenuViewport`, `navigationMenuTriggerStyle`

| Option | Type | Description |
| --- | --- | --- |
| `viewport` | `boolean` | Show panels in a shared viewport. |

```tsx
() => (
    <NavigationMenu>
      <NavigationMenuList>
        <NavigationMenuItem>
          <NavigationMenuTrigger>Admin</NavigationMenuTrigger>
          <NavigationMenuContent>
            <NavigationMenuLink href="#">Users</NavigationMenuLink>
            <NavigationMenuLink href="#">Teams</NavigationMenuLink>
          </NavigationMenuContent>
        </NavigationMenuItem>
        <NavigationMenuItem>
          <NavigationMenuLink href="#">Settings</NavigationMenuLink>
        </NavigationMenuItem>
      </NavigationMenuList>
    </NavigationMenu>
  )
```

### Pagination

Links between pages of results.

Exports: `Pagination`, `PaginationContent`, `PaginationEllipsis`, `PaginationItem`, `PaginationLink`, `PaginationNext`, `PaginationPrevious`

| Option | Type | Description |
| --- | --- | --- |
| `isActive` | `boolean` | Marks the current page, set on PaginationLink. |

```tsx
() => (
    <Pagination className="mx-0 w-fit">
      <PaginationContent>
        <PaginationItem>
          <PaginationPrevious href="#" />
        </PaginationItem>
        <PaginationItem>
          <PaginationLink href="#" isActive>
            1
          </PaginationLink>
        </PaginationItem>
        <PaginationItem>
          <PaginationLink href="#">2</PaginationLink>
        </PaginationItem>
        <PaginationItem>
          <PaginationEllipsis />
        </PaginationItem>
        <PaginationItem>
          <PaginationNext href="#" />
        </PaginationItem>
      </PaginationContent>
    </Pagination>
  )
```

### Sidebar

The console's collapsible side navigation.

Exports: `Sidebar`, `SidebarContent`, `SidebarFooter`, `SidebarGroup`, `SidebarGroupAction`, `SidebarGroupContent`, `SidebarGroupLabel`, `SidebarHeader`, `SidebarInput`, `SidebarInset`, `SidebarMenu`, `SidebarMenuAction`, `SidebarMenuBadge`, `SidebarMenuButton`, `SidebarMenuItem`, `SidebarMenuSkeleton`, `SidebarMenuSub`, `SidebarMenuSubButton`, `SidebarMenuSubItem`, `SidebarProvider`, `SidebarRail`, `SidebarSeparator`, `SidebarTrigger`, `useSidebar`

| Option | Type | Description |
| --- | --- | --- |
| `variant` | `"sidebar" \| "floating" \| "inset"` | Visual style. |
| `collapsible` | `"offcanvas" \| "icon" \| "none"` | How it collapses. |

```tsx
() => (
    <SidebarProvider className="min-h-0">
      <Sidebar collapsible="none" className="rounded-lg border">
        <SidebarHeader className="text-sm font-medium">Example App</SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupLabel>Admin</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton isActive>Users</SidebarMenuButton>
                </SidebarMenuItem>
                <SidebarMenuItem>
                  <SidebarMenuButton>Teams</SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
      </Sidebar>
    </SidebarProvider>
  )
```

### Tabs

Switches between related views in place.

Exports: `Tabs`, `TabsList`, `TabsTrigger`, `TabsContent`, `tabsListVariants`

Variants: `default`, `line`

| Option | Type | Description |
| --- | --- | --- |
| `value` | `string` | Controlled tab. |
| `variant` | `"default" \| "line"` | Visual style, set on TabsList. |

```tsx
() => (
    <Tabs defaultValue="general" className="max-w-md">
      <TabsList>
        <TabsTrigger value="general">General</TabsTrigger>
        <TabsTrigger value="members">Members</TabsTrigger>
      </TabsList>
      <TabsContent value="general">General settings for this App.</TabsContent>
      <TabsContent value="members">People with access to this App.</TabsContent>
    </Tabs>
  )
```

### Command

A searchable command list.

Exports: `Command`, `CommandDialog`, `CommandInput`, `CommandList`, `CommandEmpty`, `CommandGroup`, `CommandItem`, `CommandShortcut`, `CommandSeparator`

| Option | Type | Description |
| --- | --- | --- |
| `value` | `string` | Controlled highlighted item. |

```tsx
() => (
    <Command className="max-w-md rounded-lg border">
      <CommandInput placeholder="Search commands" />
      <CommandList>
        <CommandEmpty>No results found.</CommandEmpty>
        <CommandGroup heading="Suggestions">
          <CommandItem>
            Open settings
            <CommandShortcut>⌘S</CommandShortcut>
          </CommandItem>
          <CommandItem>Invite a teammate</CommandItem>
        </CommandGroup>
      </CommandList>
    </Command>
  )
```

## Overlays and dialogs

### Alert dialog

Interrupts to confirm a consequential action.

Exports: `AlertDialog`, `AlertDialogAction`, `AlertDialogCancel`, `AlertDialogContent`, `AlertDialogDescription`, `AlertDialogFooter`, `AlertDialogHeader`, `AlertDialogMedia`, `AlertDialogOverlay`, `AlertDialogPortal`, `AlertDialogTitle`, `AlertDialogTrigger`

| Option | Type | Description |
| --- | --- | --- |
| `open` | `boolean` | Controlled open state. |

```tsx
() => (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="destructive">Delete App</Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this App?</AlertDialogTitle>
          <AlertDialogDescription>This can't be undone.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction>Delete</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
```

### Dialog

A modal window for a focused task.

Exports: `Dialog`, `DialogClose`, `DialogContent`, `DialogDescription`, `DialogFooter`, `DialogHeader`, `DialogOverlay`, `DialogPortal`, `DialogTitle`, `DialogTrigger`

| Option | Type | Description |
| --- | --- | --- |
| `open` | `boolean` | Controlled open state. |

```tsx
() => (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline">Edit profile</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit profile</DialogTitle>
          <DialogDescription>Changes apply to every workspace.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
```

### Drawer

A panel that slides in, suited to small screens.

Exports: `Drawer`, `DrawerPortal`, `DrawerOverlay`, `DrawerTrigger`, `DrawerClose`, `DrawerContent`, `DrawerHeader`, `DrawerFooter`, `DrawerTitle`, `DrawerDescription`

| Option | Type | Description |
| --- | --- | --- |
| `direction` | `"top" \| "bottom" \| "left" \| "right"` | The edge it opens from. |

```tsx
() => (
    <Drawer>
      <DrawerTrigger asChild>
        <Button variant="outline">Open drawer</Button>
      </DrawerTrigger>
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle>Filters</DrawerTitle>
          <DrawerDescription>Narrow down the results.</DrawerDescription>
        </DrawerHeader>
        <DrawerFooter>
          <Button>Apply</Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
```

### Sheet

A side panel for details or forms.

Exports: `Sheet`, `SheetTrigger`, `SheetClose`, `SheetContent`, `SheetHeader`, `SheetFooter`, `SheetTitle`, `SheetDescription`

| Option | Type | Description |
| --- | --- | --- |
| `side` | `"top" \| "right" \| "bottom" \| "left"` | The edge it opens from, set on SheetContent. |

```tsx
() => (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="outline">Open sheet</Button>
      </SheetTrigger>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>User details</SheetTitle>
          <SheetDescription>Status, roles and recent activity.</SheetDescription>
        </SheetHeader>
      </SheetContent>
    </Sheet>
  )
```

### Popover

Floating content opened by a trigger.

Exports: `Popover`, `PopoverAnchor`, `PopoverContent`, `PopoverDescription`, `PopoverHeader`, `PopoverTitle`, `PopoverTrigger`

| Option | Type | Description |
| --- | --- | --- |
| `open` | `boolean` | Controlled open state. |

```tsx
() => (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline">Show details</Button>
      </PopoverTrigger>
      <PopoverContent>Last synced five minutes ago.</PopoverContent>
    </Popover>
  )
```

### Hover card

A preview shown on hover or focus.

Exports: `HoverCard`, `HoverCardTrigger`, `HoverCardContent`

| Option | Type | Description |
| --- | --- | --- |
| `openDelay` | `number` | Delay before opening, in milliseconds. |

```tsx
() => (
    <HoverCard>
      <HoverCardTrigger asChild>
        <Button variant="link">Example App</Button>
      </HoverCardTrigger>
      <HoverCardContent>An isolated workspace for one project.</HoverCardContent>
    </HoverCard>
  )
```

### Tooltip

A short label on hover or focus. Requires TooltipProvider at the root.

Exports: `Tooltip`, `TooltipContent`, `TooltipProvider`, `TooltipTrigger`

| Option | Type | Description |
| --- | --- | --- |
| `delayDuration` | `number` | Delay before opening, in milliseconds. |

```tsx
() => (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="outline">Hover me</Button>
      </TooltipTrigger>
      <TooltipContent>Opens the audit log</TooltipContent>
    </Tooltip>
  )
```

### Dropdown menu

A list of actions opened by a trigger.

Exports: `DropdownMenu`, `DropdownMenuPortal`, `DropdownMenuTrigger`, `DropdownMenuContent`, `DropdownMenuGroup`, `DropdownMenuLabel`, `DropdownMenuItem`, `DropdownMenuCheckboxItem`, `DropdownMenuRadioGroup`, `DropdownMenuRadioItem`, `DropdownMenuSeparator`, `DropdownMenuShortcut`, `DropdownMenuSub`, `DropdownMenuSubTrigger`, `DropdownMenuSubContent`

| Option | Type | Description |
| --- | --- | --- |
| `variant` | `"default" \| "destructive"` | Item style, set on DropdownMenuItem. |

```tsx
() => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline">Actions</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuGroup>
          <DropdownMenuLabel>Row actions</DropdownMenuLabel>
          <DropdownMenuItem>Edit</DropdownMenuItem>
          <DropdownMenuItem>Duplicate</DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive">Delete</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
```

### Context menu

A list of actions opened by right-clicking.

Exports: `ContextMenu`, `ContextMenuTrigger`, `ContextMenuContent`, `ContextMenuItem`, `ContextMenuCheckboxItem`, `ContextMenuRadioItem`, `ContextMenuLabel`, `ContextMenuSeparator`, `ContextMenuShortcut`, `ContextMenuGroup`, `ContextMenuPortal`, `ContextMenuSub`, `ContextMenuSubContent`, `ContextMenuSubTrigger`, `ContextMenuRadioGroup`

| Option | Type | Description |
| --- | --- | --- |
| `variant` | `"default" \| "destructive"` | Item style, set on ContextMenuItem. |

```tsx
() => (
    <ContextMenu>
      <ContextMenuTrigger className="text-muted-foreground flex h-24 max-w-xs items-center justify-center rounded-lg border border-dashed text-sm">
        Right-click here
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem>Copy link</ContextMenuItem>
        <ContextMenuItem>Rename</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
```

## Feedback and status

### Alert

A prominent inline message.

Exports: `Alert`, `AlertTitle`, `AlertDescription`, `AlertAction`

Variants: `default`, `destructive`

| Option | Type | Description |
| --- | --- | --- |
| `variant` | `"default" \| "destructive"` | Visual emphasis. |

```tsx
() => (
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
  )
```

### Progress

Shows how far a task has run.

Exports: `Progress`

| Option | Type | Description |
| --- | --- | --- |
| `value` | `number` | Percent complete. |

```tsx
() => <Progress value={60} aria-label="Import progress" className="max-w-xs" />
```

### Skeleton

A placeholder shown while content loads.

Exports: `Skeleton`

| Option | Type | Description |
| --- | --- | --- |
| `className` | `string` | Sets its size. |

```tsx
() => (
    <div className="flex max-w-xs flex-col gap-2">
      <Skeleton className="h-4 w-3/4" />
      <Skeleton className="h-4 w-1/2" />
    </div>
  )
```

### Spinner

An indicator for indeterminate loading.

Exports: `Spinner`

| Option | Type | Description |
| --- | --- | --- |
| `className` | `string` | Sets its size. |

```tsx
() => <Spinner />
```

### Toast

Brief notifications. Mount Toaster once, then call toast().

Exports: `Toaster`, `toast`

| Option | Type | Description |
| --- | --- | --- |
| `position` | `string` | Where toasts appear, set on Toaster. |
| `toast(message)` | `function` | Shows a toast. |

```tsx
() => (
    <Button variant="outline" onClick={() => toast("Settings saved")}>
      Show toast
    </Button>
  )
```

### Empty

Explains that a view has nothing to show.

Exports: `Empty`, `EmptyHeader`, `EmptyTitle`, `EmptyDescription`, `EmptyContent`, `EmptyMedia`

| Option | Type | Description |
| --- | --- | --- |
| `variant` | `"default" \| "icon"` | Media style, set on EmptyMedia. |

```tsx
() => (
    <Empty className="max-w-md border">
      <EmptyHeader>
        <EmptyTitle>No Apps yet</EmptyTitle>
        <EmptyDescription>Create an App to start inviting your team.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button>Create App</Button>
      </EmptyContent>
    </Empty>
  )
```

### Badge

A compact label for a status or category.

Exports: `Badge`, `badgeVariants`

Variants: `default`, `secondary`, `destructive`, `outline`, `ghost`, `link`

| Option | Type | Description |
| --- | --- | --- |
| `variant` | `"default" \| "secondary" \| "destructive" \| "outline" \| "ghost" \| "link"` | Visual style. |
| `asChild` | `boolean` | Render into the child element instead of a new one. |

```tsx
() => <Badge>Active</Badge>
```

## Layout

### Accordion

Sections that expand and collapse.

Exports: `Accordion`, `AccordionItem`, `AccordionTrigger`, `AccordionContent`

| Option | Type | Description |
| --- | --- | --- |
| `type` | `"single" \| "multiple"` | How many can be open. |
| `collapsible` | `boolean` | Allow closing the open section. |

```tsx
() => (
    <Accordion type="single" collapsible className="max-w-md">
      <AccordionItem value="one">
        <AccordionTrigger>What is an App?</AccordionTrigger>
        <AccordionContent>An isolated workspace for a project or team.</AccordionContent>
      </AccordionItem>
      <AccordionItem value="two">
        <AccordionTrigger>Who can see it?</AccordionTrigger>
        <AccordionContent>Only the people and teams assigned to it.</AccordionContent>
      </AccordionItem>
    </Accordion>
  )
```

### Aspect ratio

Keeps content at a fixed ratio.

Exports: `AspectRatio`

| Option | Type | Description |
| --- | --- | --- |
| `ratio` | `number` | Width divided by height. |

```tsx
() => (
    <div className="w-64">
      <AspectRatio ratio={16 / 9} className="bg-muted flex items-center justify-center rounded-lg text-sm">
        16 by 9
      </AspectRatio>
    </div>
  )
```

### Card

A bordered container for related content.

Exports: `Card`, `CardHeader`, `CardFooter`, `CardTitle`, `CardAction`, `CardDescription`, `CardContent`

| Option | Type | Description |
| --- | --- | --- |
| `size` | `"default" \| "sm"` | Padding density. |

```tsx
() => (
    <Card className="max-w-md">
      <CardHeader>
        <CardTitle>Example App</CardTitle>
        <CardDescription>An isolated workspace.</CardDescription>
        <CardAction>
          <Button size="sm" variant="outline">
            Edit
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="text-sm">Three enabled modules and twelve members.</CardContent>
      <CardFooter className="text-muted-foreground text-sm">Updated today</CardFooter>
    </Card>
  )
```

### Carousel

Scrolls through items one at a time.

Exports: `Carousel`, `CarouselContent`, `CarouselItem`, `CarouselPrevious`, `CarouselNext`, `useCarousel`

| Option | Type | Description |
| --- | --- | --- |
| `orientation` | `"horizontal" \| "vertical"` | Scroll direction. |

```tsx
() => (
    <Carousel className="mx-12 max-w-xs">
      <CarouselContent>
        {slides.map((slide) => (
          <CarouselItem key={slide}>
            <div className="bg-muted flex h-24 items-center justify-center rounded-lg text-sm">{slide}</div>
          </CarouselItem>
        ))}
      </CarouselContent>
      <CarouselPrevious />
      <CarouselNext />
    </Carousel>
  )
```

### Collapsible

Shows and hides one section.

Exports: `Collapsible`, `CollapsibleTrigger`, `CollapsibleContent`

| Option | Type | Description |
| --- | --- | --- |
| `open` | `boolean` | Controlled open state. |

```tsx
() => (
    <Collapsible className="group/example max-w-md">
      <CollapsibleTrigger asChild>
        <Button variant="ghost">
          <ChevronRightIcon
            data-icon="inline-start"
            className="transition-transform group-data-[state=open]/example:rotate-90"
          />
          Advanced settings
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="p-2 text-sm">Retention and export options.</CollapsibleContent>
    </Collapsible>
  )
```

### Resizable panels

Panels that people can resize.

Exports: `ResizableHandle`, `ResizablePanel`, `ResizablePanelGroup`

| Option | Type | Description |
| --- | --- | --- |
| `orientation` | `"horizontal" \| "vertical"` | Layout direction. |
| `defaultSize` | `number` | A panel's starting size, in percent. |

```tsx
() => (
    <ResizablePanelGroup orientation="horizontal" className="h-32 max-w-md rounded-lg border">
      <ResizablePanel defaultSize={40}>
        <div className="flex h-full items-center justify-center text-sm">Navigation</div>
      </ResizablePanel>
      <ResizableHandle withHandle aria-label="Resize panels" />
      <ResizablePanel defaultSize={60}>
        <div className="flex h-full items-center justify-center text-sm">Content</div>
      </ResizablePanel>
    </ResizablePanelGroup>
  )
```

### Scroll area

A scrolling region with styled scrollbars.

Exports: `ScrollArea`, `ScrollBar`

| Option | Type | Description |
| --- | --- | --- |
| `children` | `ReactNode` | Content to display. |

```tsx
() => (
    <ScrollArea className="h-32 max-w-xs rounded-lg border">
      <div className="p-3 text-sm">
        {auditDays.map((day) => (
          <div key={day} className="py-1">
            {day}
          </div>
        ))}
      </div>
    </ScrollArea>
  )
```

### Separator

Divides content.

Exports: `Separator`

| Option | Type | Description |
| --- | --- | --- |
| `orientation` | `"horizontal" \| "vertical"` | Direction. |

```tsx
() => (
    <div className="max-w-xs text-sm">
      <p>Profile</p>
      <Separator className="my-2" />
      <p>Preferences</p>
    </div>
  )
```

### Item

A row with media, content and actions.

Exports: `Item`, `ItemMedia`, `ItemContent`, `ItemActions`, `ItemGroup`, `ItemSeparator`, `ItemTitle`, `ItemDescription`, `ItemHeader`, `ItemFooter`

Variants: `default`, `outline`, `muted`

| Option | Type | Description |
| --- | --- | --- |
| `variant` | `"default" \| "outline" \| "muted"` | Visual style. |
| `size` | `"default" \| "sm" \| "xs"` | Density. |

```tsx
function exampleItem(variant?: "default" | "outline" | "muted") {
  return (
    <Item {...(variant ? { variant } : {})} className="max-w-md">
      <ItemMedia variant="icon">
        <FolderIcon />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>Example App</ItemTitle>
        <ItemDescription>Three enabled modules</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button size="sm" variant="outline">
          Open
        </Button>
      </ItemActions>
    </Item>
  );
}

() => exampleItem()
```

### Direction

Sets reading direction for components inside it.

Exports: `DirectionProvider`, `useDirection`

| Option | Type | Description |
| --- | --- | --- |
| `dir` | `"ltr" \| "rtl"` | Reading direction. |

```tsx
() => (
    <DirectionProvider dir="ltr">
      <p className="text-sm">Components inside this provider use left-to-right behavior.</p>
    </DirectionProvider>
  )
```

## Data display

### Avatar

Represents a person or team.

Exports: `Avatar`, `AvatarImage`, `AvatarFallback`, `AvatarGroup`, `AvatarGroupCount`, `AvatarBadge`

| Option | Type | Description |
| --- | --- | --- |
| `size` | `"default" \| "sm" \| "lg"` | Size. |

```tsx
() => (
    <Avatar>
      <AvatarFallback>AK</AvatarFallback>
    </Avatar>
  )
```

### Table

A basic styled table. Use DataTable for interactive data.

Exports: `Table`, `TableHeader`, `TableBody`, `TableFooter`, `TableHead`, `TableRow`, `TableCell`, `TableCaption`

| Option | Type | Description |
| --- | --- | --- |
| `children` | `ReactNode` | Content to display. |

```tsx
() => (
    <Table className="max-w-md">
      <TableCaption>Roles in this org</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>Role</TableHead>
          <TableHead className="text-right">Members</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {roles.map((role) => (
          <TableRow key={role.name}>
            <TableCell>{role.name}</TableCell>
            <TableCell className="text-right tabular-nums">{role.members}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
```

### Chart

Recharts container styled with chart tokens. Use ChartCard for a complete widget.

Exports: `ChartContainer`, `ChartTooltip`, `ChartTooltipContent`, `ChartLegend`, `ChartLegendContent`, `ChartStyle`

| Option | Type | Description |
| --- | --- | --- |
| `config` | `ChartConfig` | Series labels and colors. |

```tsx
() => (
    <ChartContainer config={chartConfig} className="h-48 max-w-md">
      <BarChart accessibilityLayer data={chartData}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="month" tickLine={false} axisLine={false} />
        <ChartTooltip content={<ChartTooltipContent />} />
        <ChartLegend content={<ChartLegendContent />} />
        <Bar dataKey="queries" fill="var(--color-queries)" radius={4} />
      </BarChart>
    </ChartContainer>
  )
```

### Code block

Shows code with a header and copy button.

Exports: `CodeBlock`, `CodeBlockHeader`, `CodeBlockTitle`, `CodeBlockActions`, `CodeBlockCopyButton`, `CodeBlockContent`, `CodeBlockLine`, `CodeBlockFooter`

Variants: `default`, `destructive`

| Option | Type | Description |
| --- | --- | --- |
| `variant` | `"default" \| "destructive"` | Visual style. |
| `size` | `"default" \| "sm"` | Density. |

```tsx
() => (
    <CodeBlock className="max-w-md">
      <CodeBlockHeader>
        <CodeBlockTitle>install.sh</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value="pnpm add @avrik-ai/core-platform" />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent>
        <CodeBlockLine>pnpm add @avrik-ai/core-platform</CodeBlockLine>
      </CodeBlockContent>
    </CodeBlock>
  )
```

### Keyboard key

Shows a keyboard shortcut.

Exports: `Kbd`, `KbdGroup`

| Option | Type | Description |
| --- | --- | --- |
| `children` | `ReactNode` | Content to display. |

```tsx
() => (
    <KbdGroup>
      <Kbd>⌘</Kbd>
      <Kbd>J</Kbd>
    </KbdGroup>
  )
```

### Data table

A dense table with sorting, search, column filters, paging, row selection and column controls. Works with all rows, or one page at a time from the product.

Exports: `DataTable`

| Option | Type | Description |
| --- | --- | --- |
| `columns` | `DataTableColumn<TRow>[]` | Column definitions, including filters. |
| `rows` | `TRow[]` | All rows in client mode, or the current page in server mode. |
| `getRowId` | `(row: TRow) => string` | Returns a stable row id. |
| `caption` | `string` | The table's accessible name. |
| `mode` | `"client" \| "server"` | Server mode never sorts or filters locally. |
| `rowCount` | `number` | The total row count, in server mode. |
| `state` | `DataTableState` | Sort, search, filters and paging, in server mode. |
| `onStateChange` | `(state: DataTableState) => void` | Called on any control, in server mode. |
| `selectable` | `boolean` | Adds row selection. |
| `rowActions` | `(row: TRow) => ReactNode` | Adds an actions column. |
| `toolbar` | `ReactNode` | Product controls next to search. |
| `status` | `"ready" \| "loading" \| "error"` | The widget's data state. |
| `errorMessage` | `string` | Shown in the error state. |
| `onRetry` | `() => void` | Adds a retry control to the error state. |
| `emptyMessage` | `string` | Shown in the empty state. |
| `labels` | `Partial<WidgetLabels>` | Replaces built-in text for this widget. |

```tsx
() => (
    <DataTable
      caption="Users"
      columns={userColumns}
      getRowId={getUserId}
      rows={mockUsers}
      selectable
      rowActions={(user) => <UserActions user={user} />}
    />
  )
```

### Chart card

A titled line, area, bar or donut chart using chart tokens, with a table view of the same values for keyboard and screen-reader users.

Exports: `ChartCard`

Variants: `line`, `area`, `bar`, `donut`

| Option | Type | Description |
| --- | --- | --- |
| `title` | `string` | The card's title and the chart's accessible name. |
| `type` | `"line" \| "area" \| "bar" \| "donut"` | Chart type. |
| `data` | `Record<string, string \| number \| null>[]` | One object per point. |
| `xKey` | `string` | The field used for the category axis. |
| `series` | `ChartSeries[]` | Fields to plot, with their labels. |
| `action` | `ReactNode` | Shown in the header, such as a DateRangeFilter. |
| `formatValue` | `(value: number) => string` | Formats values in the table view. |
| `status` | `"ready" \| "loading" \| "error"` | The widget's data state. |
| `errorMessage` | `string` | Shown in the error state. |
| `onRetry` | `() => void` | Adds a retry control to the error state. |
| `emptyMessage` | `string` | Shown in the empty state. |
| `labels` | `Partial<WidgetLabels>` | Replaces built-in text for this widget. |

```tsx
() => <ChartCard {...chartBase} type="line" data={chartData} />
```

### KPI card

A key number with an optional comparison, shown by icon and text as well as color.

Exports: `KpiCard`

| Option | Type | Description |
| --- | --- | --- |
| `label` | `string` | What the number measures. |
| `value` | `string \| number \| null` | Numbers use the provider's locale. Null shows the empty state. |
| `icon` | `ReactNode` | Shown above the label. |
| `change` | `KpiChange` | The comparison: value, direction and sentiment. |
| `footnote` | `string` | Shown under the value. |
| `status` | `"ready" \| "loading" \| "error"` | The widget's data state. |
| `errorMessage` | `string` | Shown in the error state. |
| `onRetry` | `() => void` | Adds a retry control to the error state. |
| `emptyMessage` | `string` | Shown in the empty state. |
| `labels` | `Partial<WidgetLabels>` | Replaces built-in text for this widget. |

```tsx
() => (
    <KpiCard label="Active users" value={1250} footnote="Last 30 days" icon={<UsersIcon className="size-4" />} />
  )
```

## Conversation

### Attachment

A file attached to a message.

Exports: `Attachment`, `AttachmentGroup`, `AttachmentMedia`, `AttachmentContent`, `AttachmentTitle`, `AttachmentDescription`, `AttachmentActions`, `AttachmentAction`, `AttachmentTrigger`

| Option | Type | Description |
| --- | --- | --- |
| `size` | `"default" \| "sm" \| "xs"` | Density. |

```tsx
() => (
    <AttachmentGroup>
      <Attachment>
        <AttachmentMedia variant="icon">
          <FileTextIcon />
        </AttachmentMedia>
        <AttachmentContent>
          <AttachmentTitle>report.pdf</AttachmentTitle>
          <AttachmentDescription>2 MB</AttachmentDescription>
        </AttachmentContent>
      </Attachment>
    </AttachmentGroup>
  )
```

### Bubble

The body of a chat message.

Exports: `BubbleGroup`, `Bubble`, `BubbleContent`, `BubbleReactions`

Variants: `default`, `secondary`, `muted`, `tinted`, `outline`, `ghost`, `destructive`

| Option | Type | Description |
| --- | --- | --- |
| `variant` | `"default" \| "secondary" \| "muted" \| "tinted" \| "outline" \| "ghost" \| "destructive"` | Visual style. |
| `align` | `"start" \| "end"` | Which side it sits on. |

```tsx
function exampleBubble(variant: "default" | "secondary" | "muted" | "tinted" | "outline" | "ghost" | "destructive") {
  return (
    <Bubble variant={variant}>
      <BubbleContent>Three runs failed last week.</BubbleContent>
    </Bubble>
  );
}

() => exampleBubble("default")
```

### Marker

Labels a point in a conversation.

Exports: `Marker`, `MarkerIcon`, `MarkerContent`, `markerVariants`

Variants: `default`, `separator`, `border`

| Option | Type | Description |
| --- | --- | --- |
| `variant` | `"default" \| "separator" \| "border"` | Visual style. |

```tsx
function exampleMarker(variant: "default" | "separator" | "border") {
  return (
    <Marker variant={variant} className="max-w-md">
      <MarkerContent>Today</MarkerContent>
    </Marker>
  );
}

() => exampleMarker("default")
```

### Message

A message with its avatar, content and footer.

Exports: `MessageGroup`, `Message`, `MessageAvatar`, `MessageContent`, `MessageFooter`, `MessageHeader`

| Option | Type | Description |
| --- | --- | --- |
| `align` | `"start" \| "end"` | Which side it sits on. |

```tsx
() => (
    <MessageGroup className="max-w-md">
      <Message>
        <MessageAvatar>
          <span className="text-xs font-medium">AI</span>
        </MessageAvatar>
        <MessageContent>
          <BubbleGroup>
            <Bubble variant="muted">
              <BubbleContent>Which App should I check?</BubbleContent>
            </Bubble>
          </BubbleGroup>
        </MessageContent>
      </Message>
    </MessageGroup>
  )
```

### Message scroller

Keeps a conversation scrolled to its latest message.

Exports: `MessageScrollerProvider`, `MessageScroller`, `MessageScrollerViewport`, `MessageScrollerContent`, `MessageScrollerItem`, `MessageScrollerButton`, `useMessageScroller`, `useMessageScrollerScrollable`, `useMessageScrollerVisibility`

| Option | Type | Description |
| --- | --- | --- |
| `scrollAnchor` | `boolean` | Anchor scrolling to this item, set on MessageScrollerItem. |

```tsx
() => (
    <MessageScrollerProvider>
      <MessageScroller className="h-40 max-w-md rounded-lg border">
        <MessageScrollerViewport aria-label="Conversation" tabIndex={0}>
          <MessageScrollerContent className="flex flex-col gap-2 p-3 text-sm">
            {scrollerMessages.map((message) => (
              <MessageScrollerItem key={message}>{message}</MessageScrollerItem>
            ))}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton />
      </MessageScroller>
    </MessageScrollerProvider>
  )
```

### Questionnaire

Steps through questions one at a time.

Exports: `Questionnaire`, `QuestionnaireActions`, `QuestionnaireChoice`, `QuestionnaireChoiceDescription`, `QuestionnaireChoices`, `QuestionnaireDescription`, `QuestionnaireError`, `QuestionnaireInput`, `QuestionnaireItem`, `QuestionnaireNext`, `QuestionnairePrevious`, `QuestionnaireProgress`, `QuestionnaireSkip`, `QuestionnaireSubmit`, `QuestionnaireTitle`

| Option | Type | Description |
| --- | --- | --- |
| `items` | `readonly QuestionnaireItemDefinition[]` | Question definitions for validation. |
| `shortcuts` | `"letters" \| "numbers"` | Keyboard shortcuts for choices. |

```tsx
() => (
    <Questionnaire className="max-w-md" onSubmit={(event) => event.preventDefault()}>
      <QuestionnaireProgress />
      <QuestionnaireItem name="environment">
        <QuestionnaireTitle>Which environment?</QuestionnaireTitle>
        <QuestionnaireChoices>
          <QuestionnaireChoice value="staging">Staging</QuestionnaireChoice>
          <QuestionnaireChoice value="production">Production</QuestionnaireChoice>
        </QuestionnaireChoices>
      </QuestionnaireItem>
      <QuestionnaireActions>
        <QuestionnaireNext>Next</QuestionnaireNext>
      </QuestionnaireActions>
    </Questionnaire>
  )
```

### Trace

Shows the steps an agent took.

Exports: `Trace`, `TraceLine`, `TraceIcon`, `TraceTitle`, `TraceDescription`, `TraceCollapsible`, `TraceCollapsibleTrigger`, `TraceCollapsibleContent`

| Option | Type | Description |
| --- | --- | --- |
| `status` | `"running" \| "error" \| "pending"` | Step status, set on TraceLine. |

```tsx
() => (
    <Trace className="max-w-md">
      <TraceIcon>
        <SearchIcon />
      </TraceIcon>
      <TraceTitle>Searched data sources</TraceTitle>
      <TraceDescription>Found 3 results</TraceDescription>
    </Trace>
  )
```
