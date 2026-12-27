/** A form has the name of the tool that opens it: on its panel, in its message and in the history. */

import { DIALOG_IDS, dialogById } from 'pdf-ui/ui';
import { describe, expect, it } from 'vitest';
import { recordingHost } from '../../command-host.fixtures';
import { buildCommands } from '../../commands';
import { panelOfDialog } from './right-panel';

/** The tool opens the panel of the fields; this form is behind a button there, whose name it has. */
const BEHIND_A_PANEL = ['form-fields'];

describe('the name of a form', () => {
  it('is the name of its tool', async () => {
    const tools = buildCommands(recordingHost().host);
    const forms = DIALOG_IDS.filter((id) => panelOfDialog(id) !== undefined && !BEHIND_A_PANEL.includes(id));
    const named = await Promise.all(forms.map(async (id) => [id, (await dialogById(id))?.titleKey] as const));
    expect(named).toEqual(
      forms.map((id) => [id, tools.find((tool) => tool.id === panelOfDialog(id))?.labelKey]),
    );
  });
});
