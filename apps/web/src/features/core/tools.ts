import type { CanvasToolId } from 'pdf-ui/tools';

/** The tools that mark selected text. */
export const MARKUP_TOOLS = ['highlight', 'underline', 'strikeout', 'squiggly'] as const;
export type MarkupTool = (typeof MARKUP_TOOLS)[number];

export function isMarkupTool(tool: CanvasToolId): tool is MarkupTool {
  return (MARKUP_TOOLS as readonly string[]).includes(tool);
}
