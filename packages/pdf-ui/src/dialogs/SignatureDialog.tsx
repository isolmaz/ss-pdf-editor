/**
 * The simple-signature dialog: draw, type or photograph a signature (or initials), then
 * place it on the page.
 *
 * It produces a picture, nothing more — `StampSource`, a trimmed PNG — and the shell places
 * it as a `/Stamp` annotation (`pdf-core/ops/image-stamp.ts`). The dialog says so in plain
 * words: a picture of a signature is not a certified digital signature, and the certificate
 * signing stays where it was (`ops/sign.ts`).
 *
 * Remembering a signature is opt-in and local: the shell keeps the picture in this browser
 * only (`apps/web/src/signature-store.ts`) when the box is ticked, and every remembered
 * entry can be used or deleted from the top of this dialog.
 */

import { ArrowUUpLeft, Certificate, Image as ImageIcon, Scribble, TextT, X } from '@phosphor-icons/react';
import { failureLine, type Translator } from 'pdf-shared';
import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '../components/Button';
import { DialogFrame } from '../components/DialogFrame';
import {
  bytesOfDataUrl,
  HANDWRITING_FACES,
  INK_COLORS,
  type InkColor,
  inkFromPhoto,
  loadHandwritingFonts,
  type SavedSignature,
  type StampSource,
  trimmedPng,
} from '../ops/stamp-source';
import { CheckField, FIELD_CLASS, Field, Segmented, SliderField } from '../tools/SettingControls';

export interface SignatureDialogProps {
  readonly t: Translator;
  readonly saved: readonly SavedSignature[];
  /** `false` in a sensitive session: nothing is stored, so the box is not offered. */
  readonly canRemember?: boolean;
  readonly onClose: () => void;
  /** The picture to place, and whether the user asked to remember it on this device. */
  readonly onPlace: (source: StampSource, remember: boolean) => void;
  readonly onForget: (id: string) => void;
  /** Sign with a certificate instead: the other tool. */
  readonly onCertificate: () => void;
}

type Tab = 'draw' | 'type' | 'upload';
type Role = 'signature' | 'initials';

/** The drawing surface's own pixels; the canvas is scaled to the dialog by CSS. */
const PAD_WIDTH = 1200;
const PAD_HEIGHT = 400;

interface StrokePoint {
  readonly x: number;
  readonly y: number;
  readonly time: number;
}

/** A stroke starts with the press that began it, so it is never empty. */
type Stroke = [StrokePoint, ...StrokePoint[]];

/** The family each typed-signature face registers under, by the id the style select holds. */
const FACE_FAMILY: Record<(typeof HANDWRITING_FACES)[number]['id'], string> = {
  dancing: HANDWRITING_FACES[0].family,
  vibes: HANDWRITING_FACES[1].family,
};

/**
 * Smooth strokes whose width follows the pen's speed: quadratic segments through the
 * midpoints of the sampled points (so a stroke has no corners where the samples are), each
 * a little thinner when the hand moved fast — the way ink behaves.
 */
function paintStrokes(context: CanvasRenderingContext2D, strokes: readonly Stroke[], color: string): void {
  context.clearRect(0, 0, PAD_WIDTH, PAD_HEIGHT);
  context.strokeStyle = color;
  context.fillStyle = color;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  const MAX = 7;
  const MIN = 2.5;
  for (const stroke of strokes) {
    const first = stroke[0];
    if (stroke.length === 1) {
      context.beginPath();
      context.arc(first.x, first.y, MAX / 2, 0, Math.PI * 2);
      context.fill();
      continue;
    }
    let width = MAX;
    let from = first;
    for (let index = 1; index < stroke.length; index += 1) {
      const point = stroke[index] as StrokePoint;
      const next = stroke[index + 1];
      const end =
        next === undefined
          ? point
          : { x: (point.x + next.x) / 2, y: (point.y + next.y) / 2, time: point.time };
      const previous = stroke[index - 1] as StrokePoint;
      const distance = Math.hypot(point.x - previous.x, point.y - previous.y);
      const speed = distance / Math.max(point.time - previous.time, 1);
      const target = Math.max(MIN, MAX - speed * 1.6);
      width = width * 0.7 + target * 0.3;
      context.lineWidth = width;
      context.beginPath();
      context.moveTo(from.x, from.y);
      context.quadraticCurveTo(point.x, point.y, end.x, end.y);
      context.stroke();
      from = end;
    }
  }
}

/** A typed name in a handwriting face, as large as fits the pad. */
function paintTyped(context: CanvasRenderingContext2D, text: string, family: string, color: string): void {
  context.clearRect(0, 0, PAD_WIDTH, PAD_HEIGHT);
  const value = text.trim();
  if (value === '') return;
  let size = 220;
  context.font = `${size}px "${family}", cursive`;
  const measured = context.measureText(value).width;
  if (measured > PAD_WIDTH * 0.9) size = Math.max(24, Math.floor((size * PAD_WIDTH * 0.9) / measured));
  context.font = `${size}px "${family}", cursive`;
  context.fillStyle = color;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(value, PAD_WIDTH / 2, PAD_HEIGHT / 2);
}

export function SignatureDialog({
  t,
  saved,
  canRemember = true,
  onClose,
  onPlace,
  onForget,
  onCertificate,
}: SignatureDialogProps) {
  const [tab, setTab] = useState<Tab>('draw');
  const [role, setRole] = useState<Role>('signature');
  const [ink, setInk] = useState<InkColor>('black');
  const [name, setName] = useState('');
  const [face, setFace] = useState<(typeof HANDWRITING_FACES)[number]['id']>('dancing');
  const [photo, setPhoto] = useState<File | null>(null);
  const [threshold, setThreshold] = useState(70);
  const [photoSource, setPhotoSource] = useState<StampSource | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [remember, setRemember] = useState(false);
  const [strokeCount, setStrokeCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [placeError, setPlaceError] = useState<string | null>(null);
  const [fontsReady, setFontsReady] = useState(false);
  const padRef = useRef<HTMLCanvasElement | null>(null);
  const typedRef = useRef<HTMLCanvasElement | null>(null);
  const strokes = useRef<Stroke[]>([]);
  const drawing = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const color = INK_COLORS[ink];

  useEffect(() => {
    void loadHandwritingFonts().then(() => setFontsReady(true));
  }, []);

  const repaintPad = useCallback(() => {
    const context = padRef.current?.getContext('2d');
    if (context) paintStrokes(context, strokes.current, color);
  }, [color]);

  useEffect(() => {
    if (tab === 'draw') repaintPad();
  }, [repaintPad, tab]);

  useEffect(() => {
    if (tab !== 'type') return;
    const context = typedRef.current?.getContext('2d');
    // A canvas does not repaint when a face finishes loading, so the generic face stands
    // in until the handwriting faces are ready and this effect runs again.
    const family = fontsReady ? FACE_FAMILY[face] : 'cursive';
    if (context) paintTyped(context, name, family, color);
  }, [color, face, fontsReady, name, tab]);

  useEffect(() => {
    if (photo === null) {
      setPhotoSource(null);
      return;
    }
    let cancelled = false;
    setPhotoError(null);
    inkFromPhoto(photo, threshold, color, role)
      .then((source) => {
        if (!cancelled) setPhotoSource(source);
      })
      .catch(() => {
        if (!cancelled) {
          setPhotoSource(null);
          setPhotoError(t('sig.upload.failed', { name: photo.name }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [color, photo, role, t, threshold]);

  const padPoint = (event: ReactPointerEvent<HTMLCanvasElement>): StrokePoint => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {
      x: ((event.clientX - bounds.left) / bounds.width) * PAD_WIDTH,
      y: ((event.clientY - bounds.top) / bounds.height) * PAD_HEIGHT,
      time: event.timeStamp,
    };
  };

  const ready = tab === 'draw' ? strokeCount > 0 : tab === 'type' ? name.trim() !== '' : photoSource !== null;

  const place = async () => {
    setBusy(true);
    setPlaceError(null);
    try {
      let source: StampSource | null = null;
      if (tab === 'draw' && padRef.current) source = await trimmedPng(padRef.current, role);
      if (tab === 'type' && typedRef.current) source = await trimmedPng(typedRef.current, role);
      if (tab === 'upload' && photoSource !== null) source = { ...photoSource, role };
      if (source !== null) onPlace(source, canRemember && remember);
    } catch (error) {
      // The picture could not be made (the canvas would not encode): say so in the dialog,
      // which stays open for another try, instead of a rejected promise nobody reads.
      setPlaceError(failureLine(error, t));
    } finally {
      setBusy(false);
    }
  };

  const roleLabel = (value: Role) => t(value === 'signature' ? 'sig.role.signature' : 'sig.role.initials');
  return (
    <DialogFrame
      t={t}
      title={t('sig.dialog.title')}
      description={t('sig.dialog.intro')}
      width="w-[32rem]"
      onClose={onClose}
      foot={
        <>
          <button
            type="button"
            onClick={onCertificate}
            className="me-auto flex min-h-pdf-control items-center gap-2 rounded-pdf-control text-start font-medium text-pdf-accent hover:underline"
          >
            <Certificate aria-hidden="true" className="size-4.5 shrink-0" />
            {t('tool.tools.sign.label')}
          </button>
          <Button size="base" variant="ghost" onClick={onClose}>
            {t('sig.cancel')}
          </Button>
          <Button size="base" variant="primary" disabled={!ready || busy} onClick={() => void place()}>
            {t('sig.place')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {saved.length > 0 ? (
          <section aria-label={t('sig.saved')} className="flex flex-col gap-1.5">
            <h3 className="font-medium">{t('sig.saved')}</h3>
            <ul className="flex flex-wrap gap-2">
              {saved.map((item) => {
                const label = roleLabel(item.role);
                return (
                  <li
                    key={item.id}
                    className="flex items-center rounded-pdf-control border border-pdf-control-line"
                  >
                    <button
                      type="button"
                      aria-label={t('sig.saved.use', { label })}
                      className="flex h-12 w-28 items-center justify-center rounded-s-pdf-control bg-pdf-paper p-1"
                      onClick={() =>
                        onPlace(
                          {
                            role: item.role,
                            bytes: bytesOfDataUrl(item.dataUrl),
                            dataUrl: item.dataUrl,
                            pixelWidth: item.width,
                            pixelHeight: item.height,
                          },
                          false,
                        )
                      }
                    >
                      <img src={item.dataUrl} alt="" className="max-h-full max-w-full object-contain" />
                    </button>
                    <button
                      type="button"
                      aria-label={t('sig.saved.delete', { label })}
                      className="flex h-12 w-7 items-center justify-center rounded-e-pdf-control text-kumo-subtle hover:bg-kumo-tint pointer-coarse:w-11"
                      onClick={() => onForget(item.id)}
                    >
                      <X aria-hidden="true" className="size-3.5" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        <Segmented
          label={t('sig.method')}
          options={[
            { value: 'draw', label: t('sig.tab.draw'), icon: Scribble },
            { value: 'type', label: t('sig.tab.type'), icon: TextT },
            { value: 'upload', label: t('sig.tab.upload'), icon: ImageIcon },
          ]}
          value={tab}
          onChange={setTab}
        />

        {tab === 'draw' ? (
          <canvas
            ref={padRef}
            width={PAD_WIDTH}
            height={PAD_HEIGHT}
            role="img"
            aria-label={t('sig.draw.area')}
            className="aspect-[3/1] w-full touch-none rounded-pdf-control border border-pdf-control-line bg-pdf-paper"
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              drawing.current = true;
              strokes.current = [...strokes.current, [padPoint(event)]];
              repaintPad();
            }}
            onPointerMove={(event) => {
              if (!drawing.current) return;
              const current = strokes.current[strokes.current.length - 1];
              if (current === undefined) return;
              const samples =
                typeof event.nativeEvent.getCoalescedEvents === 'function'
                  ? event.nativeEvent.getCoalescedEvents()
                  : [event.nativeEvent];
              const bounds = event.currentTarget.getBoundingClientRect();
              for (const sample of samples) {
                current.push({
                  x: ((sample.clientX - bounds.left) / bounds.width) * PAD_WIDTH,
                  y: ((sample.clientY - bounds.top) / bounds.height) * PAD_HEIGHT,
                  time: sample.timeStamp,
                });
              }
              repaintPad();
            }}
            onPointerUp={() => {
              if (!drawing.current) return;
              drawing.current = false;
              setStrokeCount(strokes.current.length);
            }}
            onPointerCancel={() => {
              drawing.current = false;
              setStrokeCount(strokes.current.length);
            }}
          />
        ) : null}

        {tab === 'type' ? (
          <>
            <div className="grid grid-cols-2 gap-3 max-phone:grid-cols-1">
              <Field label={t('sig.type.label')}>
                <input
                  type="text"
                  value={name}
                  maxLength={80}
                  autoComplete="name"
                  aria-label={t('sig.type.label')}
                  placeholder={t('sig.type.placeholder')}
                  onChange={(event) => setName(event.target.value)}
                  className={FIELD_CLASS}
                />
              </Field>
              <Field label={t('sig.type.font')}>
                <select
                  value={face}
                  aria-label={t('sig.type.font')}
                  onChange={(event) => setFace(event.target.value as typeof face)}
                  className={FIELD_CLASS}
                >
                  {HANDWRITING_FACES.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <canvas
              ref={typedRef}
              width={PAD_WIDTH}
              height={PAD_HEIGHT}
              role="img"
              aria-label={t('sig.preview')}
              className="aspect-[3/1] w-full rounded-pdf-control border border-pdf-control-line bg-pdf-paper"
            />
          </>
        ) : null}

        {tab === 'upload' ? (
          <>
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center gap-3">
                <Button size="base" variant="outline" onClick={() => fileRef.current?.click()}>
                  {t('sig.upload.choose')}
                </Button>
                <span className="min-w-0 truncate text-kumo-subtle">
                  {photo?.name ?? t('dialog.field.noFile')}
                </span>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  hidden
                  aria-label={t('sig.upload.choose')}
                  onChange={(event) => {
                    setPhoto(event.target.files?.[0] ?? null);
                    event.target.value = '';
                  }}
                />
              </div>
              <p className="text-xs text-kumo-subtle">{t('sig.upload.hint')}</p>
            </div>
            <SliderField
              label={t('sig.upload.threshold')}
              text={t('ann.tool.opacityValue', { value: threshold })}
              min={20}
              max={95}
              step={1}
              value={threshold}
              onChange={setThreshold}
            />
            <div className="flex aspect-[3/1] w-full items-center justify-center rounded-pdf-control border border-pdf-control-line bg-pdf-paper scheme-light">
              {photoSource === null ? (
                <span className="px-2 text-center text-kumo-subtle">{photoError ?? t('sig.preview')}</span>
              ) : (
                <img
                  src={photoSource.dataUrl}
                  alt={t('sig.preview')}
                  className="max-h-full max-w-full object-contain"
                />
              )}
            </div>
          </>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2">
          {tab === 'draw' ? (
            <span className="-ms-2 flex items-center gap-2">
              <button
                type="button"
                className="flex h-pdf-control items-center gap-2 rounded-pdf-control px-2 hover:bg-kumo-tint"
                disabled={strokeCount === 0}
                onClick={() => {
                  strokes.current = strokes.current.slice(0, -1);
                  setStrokeCount(strokes.current.length);
                  repaintPad();
                }}
              >
                <ArrowUUpLeft aria-hidden="true" className="size-4" />
                {t('sig.draw.undo')}
              </button>
              <button
                type="button"
                className="flex h-pdf-control items-center gap-2 rounded-pdf-control px-2 hover:bg-kumo-tint"
                disabled={strokeCount === 0}
                onClick={() => {
                  strokes.current = [];
                  setStrokeCount(0);
                  repaintPad();
                }}
              >
                {t('sig.draw.clear')}
              </button>
            </span>
          ) : null}
          <fieldset aria-label={t('sig.color')} className="flex gap-3">
            {(Object.keys(INK_COLORS) as InkColor[]).map((value) => (
              <button
                key={value}
                type="button"
                aria-label={t(`sig.color.${value}`)}
                aria-pressed={ink === value}
                onClick={() => setInk(value)}
                className="size-7 rounded-pdf-control border border-pdf-control-line aria-pressed:ring-2 aria-pressed:ring-pdf-accent aria-pressed:ring-offset-2 aria-pressed:ring-offset-kumo-base pointer-coarse:size-11"
                style={{ backgroundColor: INK_COLORS[value] }}
              />
            ))}
          </fieldset>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          {canRemember ? (
            <CheckField label={t('sig.remember')} checked={remember} onChange={setRemember} />
          ) : null}
          <div className="ms-auto flex items-center gap-2">
            <span className="font-medium">{t('sig.role')}</span>
            <Segmented
              label={t('sig.role')}
              options={(['signature', 'initials'] as const).map((value) => ({
                value,
                label: roleLabel(value),
              }))}
              value={role}
              onChange={setRole}
            />
          </div>
        </div>

        <p className="text-xs text-kumo-subtle">
          {canRemember && remember ? `${t('sig.remember.hint')} ` : ''}
          {t('sig.notCertified')}
        </p>

        {placeError === null ? null : (
          <p role="alert" className="text-kumo-danger">
            {placeError}
          </p>
        )}
      </div>
    </DialogFrame>
  );
}
