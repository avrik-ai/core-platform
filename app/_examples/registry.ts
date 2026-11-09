import { actionsExamples } from "./actions";
import { conversationExamples } from "./conversation";
import { dataDisplayExamples } from "./data-display";
import { feedbackExamples } from "./feedback";
import { formsExamples } from "./forms";
import { layoutExamples } from "./layout";
import { navigationExamples } from "./navigation";
import { overlaysExamples } from "./overlays";
import type { ExampleMap } from "./types";
import { widgetsExamples } from "./widgets";

export const exampleRegistry: ExampleMap = {
  ...actionsExamples,
  ...formsExamples,
  ...navigationExamples,
  ...overlaysExamples,
  ...feedbackExamples,
  ...layoutExamples,
  ...dataDisplayExamples,
  ...conversationExamples,
  ...widgetsExamples,
};
