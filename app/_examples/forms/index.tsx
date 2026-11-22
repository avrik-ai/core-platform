"use client";

import {
  Calendar,
  Checkbox,
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
  InputOTP,
  InputOTPGroup,
  InputOTPSeparator,
  InputOTPSlot,
  Label,
  NativeSelect,
  NativeSelectOption,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
  Slider,
  Switch,
  Textarea,
} from "@avrik-ai/core-platform/ui";
import { SearchIcon } from "lucide-react";

import type { ExampleMap } from "../types";

const regions = ["Europe", "North America", "South America", "Asia Pacific"];

export const formsExamples: ExampleMap = {
  "input/Default": () => <Input aria-label="Workspace name" placeholder="Workspace name" className="max-w-xs" />,
  "input/Disabled": () => <Input aria-label="Workspace ID" value="wks-1024" disabled readOnly className="max-w-xs" />,
  "input-group/Default": () => (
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
  ),
  "input-otp/Default": () => (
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
  ),
  "textarea/Default": () => <Textarea aria-label="Description" placeholder="Describe this App" className="max-w-md" />,
  "native-select/Default": () => (
    <NativeSelect aria-label="Region">
      {regions.map((region) => (
        <NativeSelectOption key={region} value={region}>
          {region}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  ),
  "select/Default": () => (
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
  ),
  "combobox/Default": () => (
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
  ),
  "checkbox/Default": () => (
    <div className="flex items-center gap-2">
      <Checkbox id="example-terms" defaultChecked />
      <Label htmlFor="example-terms">Send weekly summary</Label>
    </div>
  ),
  "radio-group/Default": () => (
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
  ),
  "switch/Default": () => (
    <div className="flex items-center gap-2">
      <Switch id="example-switch" defaultChecked />
      <Label htmlFor="example-switch">Enable notifications</Label>
    </div>
  ),
  "slider/Default": () => <Slider defaultValue={[40]} max={100} step={1} aria-label="Retention" className="max-w-xs" />,
  "label/Default": () => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="example-label">Display name</Label>
      <Input id="example-label" className="max-w-xs" />
    </div>
  ),
  "field/Default": () => (
    <FieldGroup className="max-w-sm">
      <Field>
        <FieldLabel htmlFor="example-field">Email address</FieldLabel>
        <Input id="example-field" type="email" placeholder="name@example.com" />
        <FieldDescription>Used for sign-in and notices.</FieldDescription>
      </Field>
    </FieldGroup>
  ),
  "field/Invalid": () => (
    <FieldGroup className="max-w-sm">
      <Field data-invalid>
        <FieldLabel htmlFor="example-field-invalid">Email address</FieldLabel>
        <Input id="example-field-invalid" type="email" aria-invalid defaultValue="not-an-email" />
        <FieldError>Enter a valid email address.</FieldError>
      </Field>
    </FieldGroup>
  ),
  "calendar/Default": () => (
    <Calendar
      mode="single"
      defaultMonth={new Date(Date.UTC(2026, 0, 15))}
      timeZone="UTC"
      className="rounded-lg border"
    />
  ),
};
