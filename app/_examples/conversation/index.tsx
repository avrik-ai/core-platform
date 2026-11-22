"use client";

import {
  Attachment,
  AttachmentContent,
  AttachmentDescription,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
  Bubble,
  BubbleContent,
  BubbleGroup,
  Marker,
  MarkerContent,
  Message,
  MessageAvatar,
  MessageContent,
  MessageGroup,
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  Questionnaire,
  QuestionnaireActions,
  QuestionnaireChoice,
  QuestionnaireChoices,
  QuestionnaireItem,
  QuestionnaireNext,
  QuestionnaireProgress,
  QuestionnaireTitle,
  Trace,
  TraceDescription,
  TraceIcon,
  TraceTitle,
} from "@avrik-ai/core-platform/ui";
import { FileTextIcon, SearchIcon } from "lucide-react";

import type { ExampleMap } from "../types";

const scrollerMessages = ["Find last week's failed runs", "Three runs failed", "Show the first one", "Here it is"];

function exampleBubble(variant: "default" | "secondary" | "muted" | "tinted" | "outline" | "ghost" | "destructive") {
  return (
    <Bubble variant={variant}>
      <BubbleContent>Three runs failed last week.</BubbleContent>
    </Bubble>
  );
}

function exampleMarker(variant: "default" | "separator" | "border") {
  return (
    <Marker variant={variant} className="max-w-md">
      <MarkerContent>Today</MarkerContent>
    </Marker>
  );
}

export const conversationExamples: ExampleMap = {
  "attachment/Default": () => (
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
  ),
  "bubble/Default": () => exampleBubble("default"),
  "bubble/Secondary": () => exampleBubble("secondary"),
  "bubble/Muted": () => exampleBubble("muted"),
  "bubble/Tinted": () => exampleBubble("tinted"),
  "bubble/Outline": () => exampleBubble("outline"),
  "bubble/Ghost": () => exampleBubble("ghost"),
  "bubble/Destructive": () => exampleBubble("destructive"),
  "marker/Default": () => exampleMarker("default"),
  "marker/Separator": () => exampleMarker("separator"),
  "marker/Border": () => exampleMarker("border"),
  "message/Default": () => (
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
  ),
  "message-scroller/Default": () => (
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
  ),
  "questionnaire/Default": () => (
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
  ),
  "trace/Default": () => (
    <Trace className="max-w-md">
      <TraceIcon>
        <SearchIcon />
      </TraceIcon>
      <TraceTitle>Searched data sources</TraceTitle>
      <TraceDescription>Found 3 results</TraceDescription>
    </Trace>
  ),
};
