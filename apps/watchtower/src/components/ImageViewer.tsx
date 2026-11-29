// The images card's viewer: one picture, big, with next/prev and a strip of
// thumbnails under it.
//
// Hand-rolled like `OmarchyModal` and the card sheet, and for the same reason:
// the vendored drawer's content column has no height and it never takes focus, so
// a full-screen picture laid out inside it would be a picture with no height. A
// `fixed` column with a fixed header, one `min-h-0` body and a fixed strip is
// three real ancestors, which is what `object-contain` needs to be bounded by.
//
// Portalled to `body`: an ancestor transform (the board's spring, the sheet's
// panel) would otherwise trap the `fixed` overlay inside that ancestor. This is
// the same reason the file drawer's zoom is portalled.
//
// The caller owns *which* picture is on screen (by id), not this component: the
// card re-reads its entries every 30 s, and an index held here would silently
// point at a different picture after a removal in another tab.
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, ExternalLink, X } from 'lucide-react';
import { stepIndex } from '../lib/imageViewer';
import { cn } from '../lib/utils';

/** One picture, as the card can address it: a row, a URL and its label. */
export interface ViewerImage {
  id: string;
  /** The row's own `/meta/<id>/data` address — day-cached and immutable. */
  url: string;
  label: string;
  /** The entry's title, when the picture was added with a note. */
  entryTitle?: string | null;
  /** The entry's description, drawn under the picture. */
  entryNote?: string | null;
}

export interface ImageViewerProps {
  images: ViewerImage[];
  /** Where in `images` to open; the caller keeps it (see the header comment). */
  index: number;
  onIndex: (index: number) => void;
  onClose: () => void;
}

/** The house ghost: 36 px, borderless, no fill. */
const GHOST =
  'inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground';

export default function ImageViewer({ images, index, onIndex, onClose }: ImageViewerProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLUListElement>(null);
  const count = images.length;
  const at = stepIndex(index, 0, count);
  const current = at >= 0 ? images[at] : undefined;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      // The arrows are the viewer's own gesture: a step here must not also scroll
      // the page behind it (or the thumbnail strip sideways).
      event.preventDefault();
      onIndex(stepIndex(at, event.key === 'ArrowRight' ? 1 : -1, count));
    };
    document.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panelRef.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [at, count, onClose, onIndex]);

  // Keep the picture on screen's thumbnail on screen too: a five-picture strip
  // scrolls on a phone, and the one that matters is the one you are looking at.
  useEffect(() => {
    if (at < 0) return;
    const thumb = stripRef.current?.children[at] as HTMLElement | undefined;
    thumb?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [at]);

  if (!current) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="image preview"
      // Opaque, not a wash: this panel covers the page, and a translucent surface
      // with a header and a strip on it shows the text it is hiding (the file
      // drawer's own lesson). Looking at a screenshot is the whole job here.
      className="fixed inset-0 z-[70] flex flex-col bg-background"
    >
      <div ref={panelRef} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
        <header className="flex shrink-0 items-center gap-2 border-b border-border px-2 py-1.5 sm:px-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-medium" title={current.label}>
              {current.entryTitle ?? current.label}
            </p>
            <p className="truncate font-mono text-[0.625rem] text-muted-foreground" aria-live="polite">
              {at + 1} / {count}
              {current.entryTitle ? ` · ${current.label}` : ''}
            </p>
          </div>
          {/* The picture as the store stores it — the one thing the viewer cannot
              do itself is put the file somewhere else (a bug report, a message). */}
          <a
            href={current.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="open the original in a new tab"
            title="open the original in a new tab"
            className={GHOST}
          >
            <ExternalLink aria-hidden="true" size={14} />
          </a>
          <button type="button" onClick={onClose} aria-label="close the preview" title="close" className={GHOST}>
            <X aria-hidden="true" size={14} />
          </button>
        </header>

        <div
          className="relative flex min-h-0 flex-1 items-center justify-center p-2 sm:p-4"
          onMouseDown={(event) => {
            // The letterbox around the picture is the backdrop: a press that
            // starts on the picture or a control must not close the viewer.
            if (event.target === event.currentTarget) onClose();
          }}
        >
          <img
            src={current.url}
            alt={current.label}
            className="max-h-full max-w-full rounded-md object-contain"
          />
          {count > 1 ? (
            <>
              {/* Transparent, at the owner's request: the picture is the thing
                  on screen and a filled plate over it hid the corner it sat on.
                  The glyph keeps `text-foreground` (the muted ghost is not
                  legible over a screenshot) and `hover:bg-accent` is still a
                  wash, so the control answers a finger without carrying a
                  surface of its own. No border either — the house style forbids
                  one on an icon-only ghost. */}
              <button
                type="button"
                data-action="image-prev"
                onClick={() => onIndex(stepIndex(at, -1, count))}
                aria-label="previous image"
                title="previous image"
                className={cn(GHOST, 'absolute left-1 top-1/2 -translate-y-1/2 text-foreground hover:bg-accent sm:left-2')}
              >
                <ChevronLeft aria-hidden="true" size={20} />
              </button>
              <button
                type="button"
                data-action="image-next"
                onClick={() => onIndex(stepIndex(at, 1, count))}
                aria-label="next image"
                title="next image"
                className={cn(GHOST, 'absolute right-1 top-1/2 -translate-y-1/2 text-foreground hover:bg-accent sm:right-2')}
              >
                <ChevronRight aria-hidden="true" size={20} />
              </button>
            </>
          ) : null}
        </div>

        {current.entryNote ? (
          <p className="line-clamp-3 shrink-0 px-3 pb-2 text-xs text-muted-foreground" title={current.entryNote}>
            {current.entryNote}
          </p>
        ) : null}

        {/* Every picture on the card, in the card's own order, so the strip is a
            map of what you are stepping through rather than a copy of one set. */}
        <ul
          ref={stripRef}
          aria-label="pictures in this project"
          className="flex shrink-0 items-center gap-1.5 overflow-x-auto overscroll-contain border-t border-border px-2 py-2"
        >
          {images.map((image, i) => (
            <li key={image.id} className="shrink-0">
              <button
                type="button"
                data-action="image-thumb"
                onClick={() => onIndex(i)}
                aria-label={`show ${image.label}`}
                aria-current={i === at ? 'true' : undefined}
                title={image.label}
                className={cn(
                  'block h-14 w-20 overflow-hidden rounded-md border transition-opacity',
                  i === at
                    ? 'border-brand opacity-100'
                    : 'border-border/60 opacity-60 hover:opacity-100',
                )}
              >
                <img src={image.url} alt="" loading="lazy" className="h-full w-full object-cover" />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>,
    document.body,
  );
}
