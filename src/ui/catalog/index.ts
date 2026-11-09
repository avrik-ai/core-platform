import { actionsEntries } from "./entries/actions.ts";
import { conversationEntries } from "./entries/conversation.ts";
import { dataDisplayEntries } from "./entries/data-display.ts";
import { feedbackEntries } from "./entries/feedback.ts";
import { formsEntries } from "./entries/forms.ts";
import { layoutEntries } from "./entries/layout.ts";
import { navigationEntries } from "./entries/navigation.ts";
import { overlaysEntries } from "./entries/overlays.ts";
import { widgetEntries } from "./entries/widgets.ts";
import type { CatalogEntry } from "./types.ts";

export const catalog: CatalogEntry[] = [
  ...actionsEntries,
  ...formsEntries,
  ...navigationEntries,
  ...overlaysEntries,
  ...feedbackEntries,
  ...layoutEntries,
  ...dataDisplayEntries,
  ...conversationEntries,
  ...widgetEntries,
];

export * from "./types.ts";
