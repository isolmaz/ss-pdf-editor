import { Copy, DownloadSimple } from '@phosphor-icons/react';
import { fittingScale } from 'pdf-core/engines/render-limit';
import { failureWords, ToolError, type Translator, toToolError } from 'pdf-shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '../components/Button';
import type { ViewerApi } from '../viewer/PdfViewerPane';
import { openWorkingPages, type WorkingBytesReader, type WorkingPages } from '../viewer/workingPages';
import { findViewerDom, type PageImage, pagesInView } from './viewer-dom';
import './tools.css';

/**
 * View snapshot: the pages the viewport shows right now,
 * composed into one PNG, ready for the clipboard or a file.
 *
 * The bitmap is rendered from **the document as a Save would write it**
 * (`viewer/workingPages.ts`), at `devicePixelRatio × scale` device pixels. The canvases
 * pdf.js painted on screen cannot be the source: a mark the reader drew and has not saved
 * is the shell's overlay over the page, not part of that canvas, so a capture of it would
 * leave every such mark out. Pages are placed where pdf.js laid them out, so spreads,
 * margins and the page gap come out the way they look on screen.
 *
 * Both actions report through `onNotice` with the shell's dictionary text; a
 * failure becomes the `ToolError` contract the shell already renders rather than
 * a raw English message.
 */

/**
 * Blob URLs are revoked once the download has started; the same
 * delay the shell's Export uses gives the browser time to pick the file up.
 */
const REVOKE_DELAY_MS = 10_000;

export interface SnapshotMenuProps {
  readonly viewer: ViewerApi | null;
  /** The open document with its unsaved marks written in — the shell's route to the working bytes. */
  readonly read: WorkingBytesReader;
  readonly open: boolean;
  readonly onClose: () => void;
  /** The interface language's translator: the panel's words follow the shell's locale. */
  readonly t: Translator;
  /** The shell's notice line (`features/core/core-store.ts`) — receives already-translated text. */
  readonly onNotice: (message: string) => void;
}

interface ReadySnapshot {
  readonly kind: 'ready';
  readonly blob: Blob;
  readonly name: string;
  /** The view had more pixels than one capture may hold, so it was drawn with fewer. */
  readonly reduced: boolean;
}

type SnapshotState = { readonly kind: 'preparing' } | ReadySnapshot;

/**
 * The clipboard action exists only where the async clipboard can take a PNG;
 * without it the action is absent rather than broken.
 */
function canCopyImage(): boolean {
  return typeof ClipboardItem === 'function' && typeof navigator.clipboard?.write === 'function';
}

/** A rejected clipboard write is a real failure — permission, or no clipboard at all. */
function copyFailure(error: unknown): ToolError {
  if (error instanceof DOMException && error.name === 'NotAllowedError') {
    return new ToolError(
      'permission-denied',
      { engine: 'ui', engineMessage: error.message },
      { cause: error },
    );
  }
  return toToolError(error, 'ui');
}

/**
 * Canvas has no CSS colour resolution of its own, so a token is resolved through
 * a probe element: the paper behind the pages stays the theme's paper in light
 * and dark alike (the token layer is the only colour vocabulary).
 */
function tokenColour(token: string): string {
  const probe = document.createElement('span');
  probe.style.color = `var(${token})`;
  probe.style.display = 'none';
  document.body.append(probe);
  const colour = getComputedStyle(probe).color;
  probe.remove();
  return colour;
}

/**
 * Draws every page of `images` (the pages the viewport shows, measured by the caller) into
 * `target`, stacked top to bottom at the viewer's own spacing. Each page is rendered from
 * `pages` at the scale it has on screen, at `devicePixelRatio` — the resolution pdf.js
 * paints the viewer at — so it is a 1:1 blit; a view past the pixel cap is drawn at the largest
 * ratio that fits (`reduced`). Resolves `null` when the browser gives no 2D
 * context, or when the capture was abandoned (`signal`).
 */
async function composeView(
  images: readonly PageImage[],
  target: HTMLCanvasElement,
  pages: WorkingPages['source'],
  signal: AbortSignal,
): Promise<{ readonly page: number; readonly reduced: boolean } | null> {
  const first = images[0] as PageImage;
  let left = first.rect.left;
  let top = first.rect.top;
  let right = first.rect.right;
  let bottom = first.rect.bottom;
  for (const image of images) {
    left = Math.min(left, image.rect.left);
    top = Math.min(top, image.rect.top);
    right = Math.max(right, image.rect.right);
    bottom = Math.max(bottom, image.rect.bottom);
  }

  const screenRatio = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
  // The whole view is one canvas, and every page is part of it.
  const dpr = fittingScale({ width: right - left, height: bottom - top }, screenRatio);
  target.width = Math.max(1, Math.round((right - left) * dpr));
  target.height = Math.max(1, Math.round((bottom - top) * dpr));
  const context = target.getContext('2d');
  if (context === null) return null;
  context.fillStyle = tokenColour('--color-pdf-paper');
  context.fillRect(0, 0, target.width, target.height);
  // One scratch canvas for every page: a full-view capture holds one page bitmap at a time.
  const scratch = document.createElement('canvas');
  try {
    for (const image of images) {
      const size = await pages.getPageSize(image.index, 1);
      await pages.renderPage(image.index, scratch, {
        scale: image.rect.width / size.width,
        devicePixelRatio: dpr,
        signal,
      });
      if (signal.aborted) return null;
      context.drawImage(
        scratch,
        (image.rect.left - left) * dpr,
        (image.rect.top - top) * dpr,
        image.rect.width * dpr,
        image.rect.height * dpr,
      );
    }
  } finally {
    scratch.width = 0;
    scratch.height = 0;
  }
  return { page: first.index, reduced: dpr < screenRatio };
}

/** File name for a capture: the page it starts on, and when it was taken. */
function snapshotName(page: number, now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `snapshot-${page + 1}-${stamp}.png`;
}

export function SnapshotMenu({ viewer, read, open, onClose, t, onNotice }: SnapshotMenuProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const previewRef = useRef<HTMLCanvasElement | null>(null);
  const urlsRef = useRef(new Set<string>());
  const timersRef = useRef(new Set<number>());
  const [snapshot, setSnapshot] = useState<SnapshotState>({ kind: 'preparing' });
  const visible = open && viewer !== null;

  // The callbacks live in a ref: composing a capture must run once per open, not
  // every time the shell re-renders with a fresh arrow function.
  const handlers = useRef({ onClose, onNotice, t, read });
  useEffect(() => {
    handlers.current = { onClose, onNotice, t, read };
  });

  const releaseUrls = useCallback(() => {
    for (const url of urlsRef.current) URL.revokeObjectURL(url);
    urlsRef.current.clear();
    for (const timer of timersRef.current) window.clearTimeout(timer);
    timersRef.current.clear();
  }, []);
  useEffect(() => releaseUrls, [releaseUrls]);

  const notice = useCallback((message: string) => {
    const { onNotice: report, onClose: close } = handlers.current;
    report(message);
    close();
  }, []);

  useEffect(() => {
    if (!visible || viewer === null) return undefined;
    // `visible` is what renders the preview canvas, and effects run after the commit.
    const target = previewRef.current as HTMLCanvasElement;

    const controller = new AbortController();
    setSnapshot({ kind: 'preparing' });
    // Only called while the capture is current: synchronously below, or from the encoder's
    // callback right after its own `aborted` check.
    const fail = (error: unknown) => {
      notice(failureWords(error, handlers.current.t).message);
    };

    // What the viewport shows is measured now, before anything is awaited: the capture is of the
    // moment it was asked for.
    const dom = findViewerDom(viewer);
    const images = dom === null ? [] : pagesInView(dom);
    if (images.length === 0) {
      fail(new ToolError('internal', { engine: 'ui', engineMessage: 'no rendered page in the viewport' }));
      return undefined;
    }

    void (async () => {
      let pages: WorkingPages | null = null;
      try {
        pages = await openWorkingPages(handlers.current.read, viewer.document, controller.signal);
        const capture = await composeView(images, target, pages.source, controller.signal);
        if (controller.signal.aborted) return; // closed while the pages were rendered
        if (capture === null) {
          fail(new ToolError('internal', { engine: 'ui', engineMessage: 'no 2D canvas context' }));
          return;
        }
        target.toBlob((blob) => {
          if (controller.signal.aborted) return; // closed while the encoder ran
          if (blob === null) {
            fail(new ToolError('internal', { engine: 'ui', engineMessage: 'canvas.toBlob returned null' }));
            return;
          }
          setSnapshot({
            kind: 'ready',
            blob,
            name: snapshotName(capture.page, new Date()),
            reduced: capture.reduced,
          });
        }, 'image/png');
      } catch (error) {
        // An abort is control flow: whoever closed the panel has already moved on.
        if (!controller.signal.aborted) fail(error);
      } finally {
        await pages?.release();
      }
    })();

    return () => {
      controller.abort();
      // A full-view capture is tens of megabytes: free it with the panel.
      target.width = 0;
      target.height = 0;
    };
  }, [visible, viewer, notice]);

  useEffect(() => {
    if (!visible) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      handlers.current.onClose();
    };
    const onPointerDown = (event: PointerEvent) => {
      const panel = panelRef.current;
      if (panel === null || !(event.target instanceof Node) || panel.contains(event.target)) return;
      handlers.current.onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [visible]);

  /** The result's sentence, with the one about a view drawn with less detail after it. */
  const report = useCallback(
    (message: string, reduced: boolean) => {
      notice(reduced ? `${message} ${handlers.current.t('tools.snapshotReduced')}` : message);
    },
    [notice],
  );

  const copyToClipboard = useCallback(async () => {
    // Only offered while `ready`: the button is disabled until then.
    const { blob, reduced } = snapshot as ReadySnapshot;
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      report(handlers.current.t('tools.snapshotCopied'), reduced);
    } catch (error) {
      notice(failureWords(copyFailure(error), handlers.current.t).message);
    }
  }, [snapshot, notice, report]);

  const download = useCallback(() => {
    // Only offered while `ready`: the button is disabled until then.
    const { blob, name, reduced } = snapshot as ReadySnapshot;
    const url = URL.createObjectURL(blob);
    urlsRef.current.add(url);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    // Revoked once the download has started; the timer is tracked, so closing or
    // unmounting the panel cannot leave a blob URL behind.
    const timer = window.setTimeout(() => {
      URL.revokeObjectURL(url);
      urlsRef.current.delete(url);
      timersRef.current.delete(timer);
    }, REVOKE_DELAY_MS);
    timersRef.current.add(timer);
    report(handlers.current.t('tools.snapshotSaved', { name }), reduced);
  }, [snapshot, report]);

  if (!visible) return null;
  const ready = snapshot.kind === 'ready';

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={t('tools.snapshot')}
      className="pdf-tools-snapshot shadow-pdf-overlay flex w-64 flex-col gap-2 rounded-md border border-kumo-line bg-kumo-base p-2"
    >
      <p className="text-xs font-semibold text-kumo-strong">{t('tools.snapshot')}</p>
      <canvas ref={previewRef} className="pdf-tools-snapshot-preview self-center rounded-sm" />
      <div className="flex flex-col gap-1">
        {canCopyImage() ? (
          <Button icon={Copy} disabled={!ready} onClick={() => void copyToClipboard()}>
            {t('tools.snapshotCopy')}
          </Button>
        ) : null}
        <Button variant="primary" icon={DownloadSimple} disabled={!ready} onClick={download}>
          {t('tools.snapshotDownload')}
        </Button>
      </div>
    </div>
  );
}
