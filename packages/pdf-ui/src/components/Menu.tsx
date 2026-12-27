/**
 * The shell's one menu: Kumo's menu primitive (base-ui) with the look of the bars it opens from, and
 * a bottom sheet with a title and a close row on the phone. Arrows, Home, End, first letters, Enter
 * and Escape are the primitive's, and so is the focus going back to the trigger.
 *
 * It has an export of its own (`pdf-ui/menu`), because the positioning code behind it does not
 * belong in the first paint: load it with the surface that shows a menu.
 */

import { Menu as BaseMenu } from '@cloudflare/kumo/primitives/menu';
import { Check, type Icon, X } from '@phosphor-icons/react';
import type { Translator } from 'pdf-shared';
import { type ReactElement, type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from 'react';

export interface MenuProps {
  readonly t: Translator;
  /** The button that opens the menu; it keeps its own name and classes. */
  readonly trigger: ReactElement;
  /** The name of the menu, and the title of the sheet. */
  readonly label: string;
  readonly side?: 'top' | 'bottom';
  readonly align?: 'start' | 'center' | 'end';
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly children: ReactNode;
}

/** Lifts the popup out of its place beside the trigger: the inline position is the primitive's. */
const SHEET_POSITION =
  'max-phone:fixed! max-phone:inset-x-0! max-phone:top-auto! max-phone:bottom-0! max-phone:transform-none!';

/** Where the menu is a sheet: the `phone` breakpoint of `tokens.css`. */
const SHEET_QUERY = '(width < 37.5em)';

/**
 * The sheet covers the page, so while it is open the page is hidden from a screen reader too. The
 * primitive does that for a dialog, not for a menu, and a menu has no `aria-modal` to say it with.
 * It happens once the focus is in the menu: Chrome does not hide what holds the focus.
 */
function useHiddenPage(open: boolean, popup: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    if (!open || !window.matchMedia(SHEET_QUERY).matches) return;
    let page: readonly Element[] = [];
    const hide = (event: FocusEvent) => {
      const menu = popup.current;
      if (page.length > 0 || menu?.contains(event.target as Node) !== true) return;
      page = [...document.body.children].filter(
        (element) => !element.contains(menu) && !element.hasAttribute('aria-hidden'),
      );
      for (const element of page) element.setAttribute('aria-hidden', 'true');
    };
    document.addEventListener('focusin', hide);
    return () => {
      document.removeEventListener('focusin', hide);
      for (const element of page) element.removeAttribute('aria-hidden');
    };
  }, [open, popup]);
}

export function Menu({
  t,
  trigger,
  label,
  side = 'bottom',
  align = 'start',
  open,
  onOpenChange,
  children,
}: MenuProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  useHiddenPage(open ?? shown, popupRef);
  /**
   * The focus goes back to the trigger unless the item put it elsewhere: in a pane it opened, or in a
   * field in the place of the trigger. What an item opens takes the focus after the primitive has
   * asked, so the answer waits for it.
   */
  const handBack = (closeType: string): false => {
    const popup = popupRef.current;
    queueMicrotask(() => {
      const active = document.activeElement;
      if (active !== null && active !== document.body && popup?.contains(active) !== true) return;
      triggerRef.current?.focus({
        preventScroll: true,
        ...(closeType === 'keyboard' ? { focusVisible: true } : {}),
      });
    });
    return false;
  };
  return (
    <BaseMenu.Root
      {...(open === undefined ? {} : { open })}
      onOpenChange={(next: boolean) => {
        setShown(next);
        onOpenChange?.(next);
      }}
    >
      <BaseMenu.Trigger ref={triggerRef} render={trigger} />
      <BaseMenu.Portal>
        <BaseMenu.Backdrop className="fixed inset-0 z-50 bg-pdf-scrim phone:hidden" />
        <BaseMenu.Positioner
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          className={`z-50 outline-none ${SHEET_POSITION}`}
        >
          <BaseMenu.Popup
            aria-label={label}
            // The primitive names a menu after its trigger, which would win over the label.
            aria-labelledby={undefined}
            ref={popupRef}
            finalFocus={handBack}
            className="focus-inset flex max-h-[min(calc(100dvh-1.5rem),var(--available-height,100dvh))] min-w-56 flex-col overflow-y-auto rounded-pdf-panel border border-kumo-line bg-kumo-elevated p-1 text-kumo-default shadow-pdf-overlay outline-none max-phone:max-h-[calc(100dvh-1.5rem)] max-phone:rounded-b-none max-phone:border-x-0 max-phone:border-b-0 max-phone:p-2"
          >
            <div className="flex items-center ps-2 phone:hidden">
              <span className="flex-1 text-lg font-semibold">{label}</span>
              <BaseMenu.Item
                aria-label={t('op.close')}
                className="flex size-11 cursor-pointer items-center justify-center rounded-pdf-control"
              >
                <X aria-hidden="true" className="size-4" />
              </BaseMenu.Item>
            </div>
            {children}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}

export interface MenuItemProps {
  readonly label: string;
  readonly icon?: Icon;
  /** Muted words after the name. */
  readonly detail?: string;
  readonly shortcut?: string | undefined;
  /** Whether the item is on; absent for an item that only does something. */
  readonly checked?: boolean | undefined;
  /** What `checked` means: one of several, or on and off by itself. */
  readonly kind?: 'radio' | 'checkbox';
  readonly disabled?: boolean | undefined;
  /** Why it is off, said by the tooltip and to a screen reader. */
  readonly disabledReason?: string | undefined;
  readonly onSelect: () => void;
}

export function MenuItem({
  label,
  icon: Glyph,
  detail,
  shortcut,
  checked,
  kind = 'checkbox',
  disabled = false,
  disabledReason,
  onSelect,
}: MenuItemProps) {
  return (
    <BaseMenu.Item
      label={label}
      disabled={disabled}
      onClick={() => onSelect()}
      {...(checked === undefined ? {} : { role: `menuitem${kind}` as const, 'aria-checked': checked })}
      {...(disabled && disabledReason !== undefined
        ? { title: disabledReason, 'aria-description': disabledReason }
        : {})}
      className="flex min-h-pdf-control cursor-pointer items-center gap-2.5 rounded-pdf-control px-2 text-sm outline-none data-[disabled]:cursor-default data-[disabled]:text-kumo-subtle data-[highlighted]:bg-pdf-accent-tint data-[highlighted]:ring-1 data-[highlighted]:ring-pdf-accent data-[highlighted]:ring-inset"
    >
      {Glyph === undefined ? null : <Glyph aria-hidden="true" className="size-4.5 shrink-0" />}
      <span className="min-w-0 flex-1">
        {label}
        {detail === undefined ? null : <span className="text-xs text-kumo-subtle"> {detail}</span>}
      </span>
      {checked === true ? <Check aria-hidden="true" className="size-4 shrink-0 text-pdf-accent" /> : null}
      {shortcut === undefined ? null : (
        <span aria-hidden="true" className="ms-4 shrink-0 text-xs text-kumo-subtle max-phone:hidden">
          {shortcut}
        </span>
      )}
    </BaseMenu.Item>
  );
}

/** A second action of the row it stands in, such as closing the document the row names. */
export function MenuIconItem({
  icon: Glyph,
  label,
  onSelect,
}: Pick<MenuItemProps, 'label' | 'onSelect'> & { readonly icon: Icon }) {
  return (
    <BaseMenu.Item
      aria-label={label}
      title={label}
      onClick={() => onSelect()}
      className="flex size-pdf-control shrink-0 cursor-pointer items-center justify-center rounded-pdf-control outline-none data-[highlighted]:bg-pdf-accent-tint data-[highlighted]:ring-1 data-[highlighted]:ring-pdf-accent data-[highlighted]:ring-inset"
    >
      <Glyph aria-hidden="true" className="size-4" />
    </BaseMenu.Item>
  );
}

export interface MenuToolProps {
  readonly label: string;
  readonly icon: Icon;
  readonly description: string;
  readonly shortcut?: string | undefined;
  /** The tool is active now. */
  readonly active: boolean;
  /** Whether the setting it switches is on; absent for a tool. */
  readonly checked?: boolean | undefined;
  /** Why the tool cannot be used now; absent when it can. */
  readonly unavailable?: string | undefined;
  readonly onSelect: () => void;
}

/** A tool with its description, in a grid of two columns; on the phone an icon over the name. */
export function MenuTool({
  label,
  icon: Glyph,
  description,
  shortcut,
  active,
  checked,
  unavailable,
  onSelect,
}: MenuToolProps) {
  return (
    <BaseMenu.Item
      label={label}
      aria-label={label}
      aria-description={unavailable ?? description}
      title={unavailable}
      disabled={unavailable !== undefined}
      onClick={() => onSelect()}
      {...(active ? { 'aria-current': true } : {})}
      {...(checked === undefined ? {} : { role: 'menuitemcheckbox' as const, 'aria-checked': checked })}
      className={`relative flex min-w-0 cursor-pointer items-start gap-3 rounded-pdf-control px-2.5 py-2 text-start text-sm outline-none data-[disabled]:cursor-default data-[highlighted]:bg-pdf-accent-tint data-[highlighted]:ring-1 data-[highlighted]:ring-pdf-accent data-[highlighted]:ring-inset max-phone:min-h-18 max-phone:flex-col max-phone:items-center max-phone:gap-1.5 max-phone:px-0.5 max-phone:pb-1 max-phone:text-center max-phone:text-xs max-phone:leading-tight ${
        active ? 'bg-pdf-accent-tint text-pdf-accent' : ''
      } ${unavailable === undefined ? '' : 'text-kumo-subtle'}`}
    >
      <Glyph
        aria-hidden="true"
        className={`size-4.5 shrink-0 max-phone:size-5.5 ${active || unavailable !== undefined ? '' : 'text-kumo-subtle max-phone:text-kumo-default'}`}
      />
      <span className="min-w-0 phone:flex-1 max-phone:max-w-full">
        <span className="block font-medium">{label}</span>
        <span className="block text-xs text-kumo-subtle max-phone:hidden">{unavailable ?? description}</span>
      </span>
      {checked === true ? (
        <Check
          aria-hidden="true"
          className="size-4 shrink-0 text-pdf-accent max-phone:absolute max-phone:end-2 max-phone:top-2"
        />
      ) : null}
      {shortcut === undefined ? null : (
        <span aria-hidden="true" className="shrink-0 text-xs text-kumo-subtle max-phone:hidden">
          {shortcut}
        </span>
      )}
    </BaseMenu.Item>
  );
}

/** Items under a heading. */
export function MenuGroup({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <BaseMenu.Group>
      <BaseMenu.GroupLabel className="px-2 pt-2 pb-1 text-xs text-kumo-subtle">{label}</BaseMenu.GroupLabel>
      {children}
    </BaseMenu.Group>
  );
}

export function MenuSeparator() {
  return <BaseMenu.Separator className="my-1 h-px shrink-0 bg-kumo-line" />;
}
