/** The message for a request refused because another tab switched org (feature 007, research R5). */
export function orgChangedMessage(orgName: string | null): string {
  return `This page is for ${orgName ?? "another organization"}. Reload to continue.`;
}
