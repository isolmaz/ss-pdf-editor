import babel from '@rolldown/plugin-babel';
import { reactCompilerPreset } from '@vitejs/plugin-react';

// The React Compiler memoises the shell and `pdf-ui`, the only packages that import React, except
// the first-paint modules that gain little from it. A compiled module carries a memo cache that
// roughly doubles its code and gzips badly, and the first-paint budget (`BUILD_BUDGETS` in
// `packages/shared/src/limits.ts`) pays for every compiled module the entry chunk holds. So the
// scope follows the chunk graph:
//   - Compiled: everything in the editor chunk (`features/shell/editor.ts`: the docks, tool rail
//     and strip, viewer, panels), where the renders are, and from the first-paint graph `App`,
//     which stabilises the props it hands the shell, and the status bar with its
//     `usePresentation` hook and `Tooltip`.
//   - Not compiled: the header and its menu bar, the shell body, the home screen, the banners
//     and overlays, the dialog/result/save hosts, the settings pickers, and the `features/`
//     hooks, stores and actions (`.ts` files). They render a few times per session, or only
//     when their own store changes.
// The editor's build and the unit suite (the root `vitest.config.ts`) both take the compiler from
// here, so the tests render the components that ship: a compiled component keeps the result of a
// call until its arguments change, so one that asks a mutable object for a value shows the first
// answer for good, and only the compiled code does that.
// A coverage run (`COVERAGE_BUILD=1`, set by `tools/coverage/report.mjs`) leaves the compiler out
// on both sides: its output carries memo-cache branches (`$[0] !== x`) that the source maps
// attribute to the component's lines, where the report would list them as uncovered.
export function reactCompiler() {
  if (process.env.COVERAGE_BUILD === '1') return [];
  const preset = reactCompilerPreset();
  return [
    babel({
      presets: [
        {
          ...preset,
          rolldown: {
            ...preset.rolldown,
            filter: {
              ...preset.rolldown.filter,
              id: {
                include: [
                  /[\\/]packages[\\/]pdf-ui[\\/]src[\\/]/,
                  /[\\/]apps[\\/]web[\\/]src[\\/](?:App\.tsx$|components[\\/]|features[\\/])/,
                ],
                exclude: [
                  /\.test\.tsx?$/,
                  /[\\/]components[\\/](?:HomeScreen|UpdateBanner|ActivityOverlay|ModernEditorHeader|PageNavigation)\.tsx$/,
                  /[\\/]features[\\/].*(?:(?:Forms|Open|Export|Results|Save|Dialog|Stamp)Surfaces?|ShellOverlays|ShellHeader|ShellBody|SignatureWarningPrompt)\.tsx$/,
                  /[\\/]features[\\/].*\.ts$/,
                  /[\\/]pdf-ui[\\/]src[\\/](?:commands[\\/]MenuBar|components[\\/](?:Language|Theme)Selector|viewer[\\/]ContextMenu|ops[\\/](?:StampPlacement|FieldCandidate)Layer)\.tsx?$/,
                ],
              },
            },
          },
        },
      ],
    }),
  ];
}
