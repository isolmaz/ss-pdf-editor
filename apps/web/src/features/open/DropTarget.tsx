import type { Translator } from 'pdf-shared';
import { OpenArea } from '../../components/OpenArea';
import { useOpen } from './open-store';

const nothing = () => undefined;

/** The open area over the page while files are dragged over the window. */
export function DropTarget({ t }: { readonly t: Translator }) {
  const dropping = useOpen((state) => state.dropping);
  if (!dropping) return null;
  return (
    <div className="absolute inset-0 z-30 flex flex-col justify-center bg-pdf-surround p-8 max-phone:p-4">
      <OpenArea t={t} dropping opening={null} failures={[]} onChoose={nothing} onRepair={nothing} />
    </div>
  );
}
