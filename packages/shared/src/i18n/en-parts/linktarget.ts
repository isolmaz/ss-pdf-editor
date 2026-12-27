/** What a link on the page says about its target (mirror of `parts/linktarget.ts`). */

export const linkTargetPart = {
  'link.hint': 'Click to select. {key}+click: {target}',
  'link.blocked':
    'This link does not open: its target is neither a page nor an address that is safe to open.',
} as const;
