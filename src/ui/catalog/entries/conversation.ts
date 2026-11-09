import type { CatalogEntry } from "../types.ts";

export const conversationEntries: CatalogEntry[] = [
  {
    slug: "attachment",
    name: "Attachment",
    kind: "component",
    category: "conversation",
    summary: "A file attached to a message.",
    exports: [
      "Attachment",
      "AttachmentGroup",
      "AttachmentMedia",
      "AttachmentContent",
      "AttachmentTitle",
      "AttachmentDescription",
      "AttachmentActions",
      "AttachmentAction",
      "AttachmentTrigger",
    ],
    options: [
      {
        name: "size",
        type: '"default" | "sm" | "xs"',
        description: "Density.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "bubble",
    name: "Bubble",
    kind: "component",
    category: "conversation",
    summary: "The body of a chat message.",
    exports: ["BubbleGroup", "Bubble", "BubbleContent", "BubbleReactions"],
    options: [
      {
        name: "variant",
        type: '"default" | "secondary" | "muted" | "tinted" | "outline" | "ghost" | "destructive"',
        description: "Visual style.",
      },
      {
        name: "align",
        type: '"start" | "end"',
        description: "Which side it sits on.",
      },
    ],
    variants: ["default", "secondary", "muted", "tinted", "outline", "ghost", "destructive"],
    examples: [
      {
        title: "Default",
        variant: "default",
      },
      {
        title: "Secondary",
        variant: "secondary",
      },
      {
        title: "Muted",
        variant: "muted",
      },
      {
        title: "Tinted",
        variant: "tinted",
      },
      {
        title: "Outline",
        variant: "outline",
      },
      {
        title: "Ghost",
        variant: "ghost",
      },
      {
        title: "Destructive",
        variant: "destructive",
      },
    ],
  },
  {
    slug: "marker",
    name: "Marker",
    kind: "component",
    category: "conversation",
    summary: "Labels a point in a conversation.",
    exports: ["Marker", "MarkerIcon", "MarkerContent", "markerVariants"],
    options: [
      {
        name: "variant",
        type: '"default" | "separator" | "border"',
        description: "Visual style.",
      },
    ],
    variants: ["default", "separator", "border"],
    examples: [
      {
        title: "Default",
        variant: "default",
      },
      {
        title: "Separator",
        variant: "separator",
      },
      {
        title: "Border",
        variant: "border",
      },
    ],
  },
  {
    slug: "message",
    name: "Message",
    kind: "component",
    category: "conversation",
    summary: "A message with its avatar, content and footer.",
    exports: ["MessageGroup", "Message", "MessageAvatar", "MessageContent", "MessageFooter", "MessageHeader"],
    options: [
      {
        name: "align",
        type: '"start" | "end"',
        description: "Which side it sits on.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "message-scroller",
    name: "Message scroller",
    kind: "component",
    category: "conversation",
    summary: "Keeps a conversation scrolled to its latest message.",
    exports: [
      "MessageScrollerProvider",
      "MessageScroller",
      "MessageScrollerViewport",
      "MessageScrollerContent",
      "MessageScrollerItem",
      "MessageScrollerButton",
      "useMessageScroller",
      "useMessageScrollerScrollable",
      "useMessageScrollerVisibility",
    ],
    options: [
      {
        name: "scrollAnchor",
        type: "boolean",
        description: "Anchor scrolling to this item, set on MessageScrollerItem.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "questionnaire",
    name: "Questionnaire",
    kind: "component",
    category: "conversation",
    summary: "Steps through questions one at a time.",
    exports: [
      "Questionnaire",
      "QuestionnaireActions",
      "QuestionnaireChoice",
      "QuestionnaireChoiceDescription",
      "QuestionnaireChoices",
      "QuestionnaireDescription",
      "QuestionnaireError",
      "QuestionnaireInput",
      "QuestionnaireItem",
      "QuestionnaireNext",
      "QuestionnairePrevious",
      "QuestionnaireProgress",
      "QuestionnaireSkip",
      "QuestionnaireSubmit",
      "QuestionnaireTitle",
    ],
    options: [
      {
        name: "items",
        type: "readonly QuestionnaireItemDefinition[]",
        description: "Question definitions for validation.",
      },
      {
        name: "shortcuts",
        type: '"letters" | "numbers"',
        description: "Keyboard shortcuts for choices.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
  {
    slug: "trace",
    name: "Trace",
    kind: "component",
    category: "conversation",
    summary: "Shows the steps an agent took.",
    exports: [
      "Trace",
      "TraceLine",
      "TraceIcon",
      "TraceTitle",
      "TraceDescription",
      "TraceCollapsible",
      "TraceCollapsibleTrigger",
      "TraceCollapsibleContent",
    ],
    options: [
      {
        name: "status",
        type: '"running" | "error" | "pending"',
        description: "Step status, set on TraceLine.",
      },
    ],
    examples: [
      {
        title: "Default",
      },
    ],
  },
];
