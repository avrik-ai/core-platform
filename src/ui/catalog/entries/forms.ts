import type { CatalogEntry } from "../types.ts";

export const formsEntries: CatalogEntry[] = [
  {
    slug: "input",
    name: "Input",
    kind: "component",
    category: "forms",
    summary: "A single-line text field.",
    exports: ["Input"],
    options: [
      {
        name: "type",
        type: "string",
        description: "HTML input type.",
      },
      {
        name: "disabled",
        type: "boolean",
        description: "Prevents editing.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
      {
        title: "Disabled",
      },
    ],
  },
  {
    slug: "input-group",
    name: "Input group",
    kind: "component",
    category: "forms",
    summary: "An input joined with icons, text or buttons.",
    exports: [
      "InputGroup",
      "InputGroupAddon",
      "InputGroupButton",
      "InputGroupText",
      "InputGroupInput",
      "InputGroupTextarea",
    ],
    options: [
      {
        name: "align",
        type: '"inline-start" | "inline-end" | "block-start" | "block-end"',
        description: "Where an addon sits, set on InputGroupAddon.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "input-otp",
    name: "One-time code input",
    kind: "component",
    category: "forms",
    summary: "Separate slots for entering a one-time code.",
    exports: ["InputOTP", "InputOTPGroup", "InputOTPSlot", "InputOTPSeparator"],
    options: [
      {
        name: "maxLength",
        type: "number",
        description: "Number of characters.",
      },
      {
        name: "onComplete",
        type: "() => void",
        description: "Called when every slot is filled.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "textarea",
    name: "Textarea",
    kind: "component",
    category: "forms",
    summary: "A multi-line text field.",
    exports: ["Textarea"],
    options: [
      {
        name: "rows",
        type: "number",
        description: "Visible lines.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "native-select",
    name: "Native select",
    kind: "component",
    category: "forms",
    summary: "A browser select element with platform styling.",
    exports: ["NativeSelect", "NativeSelectOptGroup", "NativeSelectOption"],
    options: [
      {
        name: "size",
        type: '"default" | "sm"',
        description: "Control size.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "select",
    name: "Select",
    kind: "component",
    category: "forms",
    summary: "A styled list for choosing one option.",
    exports: [
      "Select",
      "SelectContent",
      "SelectGroup",
      "SelectItem",
      "SelectLabel",
      "SelectScrollDownButton",
      "SelectScrollUpButton",
      "SelectSeparator",
      "SelectTrigger",
      "SelectValue",
    ],
    options: [
      {
        name: "value",
        type: "string",
        description: "Controlled selection.",
      },
      {
        name: "onValueChange",
        type: "(value: string) => void",
        description: "Called when the selection changes.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "combobox",
    name: "Combobox",
    kind: "component",
    category: "forms",
    summary: "A searchable list for choosing an option.",
    exports: [
      "Combobox",
      "ComboboxInput",
      "ComboboxContent",
      "ComboboxList",
      "ComboboxItem",
      "ComboboxGroup",
      "ComboboxLabel",
      "ComboboxCollection",
      "ComboboxEmpty",
      "ComboboxSeparator",
      "ComboboxChips",
      "ComboboxChip",
      "ComboboxChipsInput",
      "ComboboxTrigger",
      "ComboboxValue",
      "useComboboxAnchor",
    ],
    options: [
      {
        name: "items",
        type: "readonly unknown[]",
        description: "Options to filter and show.",
      },
      {
        name: "value",
        type: "unknown",
        description: "Controlled selection.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "checkbox",
    name: "Checkbox",
    kind: "component",
    category: "forms",
    summary: "Selects or clears a single option.",
    exports: ["Checkbox"],
    options: [
      {
        name: "checked",
        type: 'boolean | "indeterminate"',
        description: "Controlled state.",
      },
      {
        name: "onCheckedChange",
        type: "(checked) => void",
        description: "Called when the state changes.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "radio-group",
    name: "Radio group",
    kind: "component",
    category: "forms",
    summary: "Chooses one option from a visible set.",
    exports: ["RadioGroup", "RadioGroupItem"],
    options: [
      {
        name: "value",
        type: "string",
        description: "Controlled selection.",
      },
      {
        name: "onValueChange",
        type: "(value: string) => void",
        description: "Called when the selection changes.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "switch",
    name: "Switch",
    kind: "component",
    category: "forms",
    summary: "Turns a setting on or off.",
    exports: ["Switch"],
    options: [
      {
        name: "checked",
        type: "boolean",
        description: "Controlled state.",
      },
      {
        name: "size",
        type: '"default" | "sm"',
        description: "Control size.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "slider",
    name: "Slider",
    kind: "component",
    category: "forms",
    summary: "Chooses a value or range along a track.",
    exports: ["Slider"],
    options: [
      {
        name: "value",
        type: "number[]",
        description: "Controlled values.",
      },
      {
        name: "min",
        type: "number",
        description: "Lowest value.",
      },
      {
        name: "max",
        type: "number",
        description: "Highest value.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "label",
    name: "Label",
    kind: "component",
    category: "forms",
    summary: "Names a form control.",
    exports: ["Label"],
    options: [
      {
        name: "htmlFor",
        type: "string",
        description: "The id of the control it names.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "field",
    name: "Field",
    kind: "component",
    category: "forms",
    summary: "Groups a control with its label, description and error.",
    exports: [
      "Field",
      "FieldLabel",
      "FieldDescription",
      "FieldError",
      "FieldGroup",
      "FieldLegend",
      "FieldSeparator",
      "FieldSet",
      "FieldContent",
      "FieldTitle",
    ],
    options: [
      {
        name: "orientation",
        type: '"vertical" | "horizontal" | "responsive"',
        description: "How the parts are arranged.",
      },
      {
        name: "data-invalid",
        type: "boolean",
        description: "Shows the invalid state.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
      {
        title: "Invalid",
      },
    ],
  },
  {
    slug: "calendar",
    name: "Calendar",
    kind: "component",
    category: "forms",
    summary: "A month grid for choosing dates.",
    exports: ["Calendar", "CalendarDayButton"],
    options: [
      {
        name: "mode",
        type: '"single" | "multiple" | "range"',
        description: "Selection type.",
      },
      {
        name: "selected",
        type: "Date | Date[] | DateRange",
        description: "Controlled selection.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
];
