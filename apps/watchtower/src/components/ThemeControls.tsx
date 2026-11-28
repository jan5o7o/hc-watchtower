// The appearance controls, and the state behind them.
//
// One panel draws these (the header's popover, `ThemePicker`), so every control
// that answers "how do I read this screen" lives in one component: the app mode,
// the text size, the two fonts and the two columns of palettes. They share this
// file — and read the stored values through `useThemeSettings`, which re-reads on
// `THEME_CHANGED` and `FONTS_CHANGED` — so the copy that did not make the change
// never shows last session's scheme or face.
//
// Stepping the text size and choosing a font deliberately do **not** dismiss the
// panel: the new size and the new face are the preview, and a panel that closes on
// every change makes two of anything impossible to compare. Only a palette, a
// mode, and the close control dismiss.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Palette } from 'lucide-react';
import { useEggTaps } from '../hooks/useEggTaps';
import {
  FONTS_CHANGED,
  MONO_FONTS,
  SANS_FONTS,
  applyFonts,
  applyMonoFont,
  applySansFont,
  readMonoFont,
  readSansFont,
} from '../lib/fonts';
import {
  FONT_SCALE_STEPS,
  SCHEMES,
  schemeLabel,
  THEME_CHANGED,
  applyAppMode,
  applyFontScale,
  applyScheme,
  readFontScale,
  readSaved,
  saveFontScale,
  type AppMode,
} from '../lib/themes';
import { cn } from '../lib/utils';

/** The app mode in effect when no scheme is: stored, or the app's own default. */
function readMode(): AppMode {
  return readSaved()?.appMode ?? 'system';
}

/**
 * One coloured glyph, not a strip of swatches.
 *
 * A four-colour bar reads as a chart legend; the palette icon tinted with the
 * scheme's accent says "a theme is active, and this is its colour" in a single
 * mark that still fits a header's icon row.
 */
export function ThemeGlyph({ id, className }: { id: string; className?: string }) {
  const scheme = SCHEMES[id];
  const colour = scheme?.p.base0D ?? scheme?.p.base0B ?? undefined;
  return <Palette className={cn('shrink-0', className)} strokeWidth={1.75} style={colour ? { color: colour } : undefined} />;
}

export interface ThemeSettings {
  /** A scheme id, or '' when one of the app's own modes is active. */
  current: string;
  appMode: AppMode;
  scale: number;
  scaleIndex: number;
  /** Step the root font size one notch. Never closes a panel. */
  step: (delta: number) => void;
  chooseMode: (mode: AppMode) => void;
  chooseScheme: (id: string) => void;
  /** The typeface for all text, and the one for code — ids from `lib/fonts.ts`. */
  sans: string;
  mono: string;
  chooseSans: (id: string) => void;
  chooseMono: (id: string) => void;
  /** What the trigger says: the scheme's name, or the app mode it is using. */
  label: string;
}

/** Read + apply the stored appearance, and keep every mounted copy in step. */
export function useThemeSettings(): ThemeSettings {
  const [current, setCurrent] = useState<string>(() => readSaved()?.id ?? '');
  // Nothing stored means the app's own palette, following the device — the same
  // answer the inline bootstrap in the route document gives. It has to be the
  // same answer in both places: the initializer used to assume `system` while the
  // `THEME_CHANGED` sync below assumed "nothing selected", so the first font step
  // quietly un-highlighted every mode on a fresh profile.
  const [appMode, setAppMode] = useState<AppMode>(() => readMode());
  // Text size lives beside the palette because both are "how do I read this
  // screen" settings.
  const [scale, setScale] = useState<number>(() => readFontScale());
  // The two typefaces are the third of that family, and are stored the same way.
  const [sans, setSans] = useState<string>(() => readSansFont());
  const [mono, setMono] = useState<string>(() => readMonoFont());

  useEffect(() => {
    const sync = () => {
      setCurrent(readSaved()?.id ?? '');
      setAppMode(readMode());
      setScale(readFontScale());
      setSans(readSansFont());
      setMono(readMonoFont());
    };
    window.addEventListener(THEME_CHANGED, sync);
    window.addEventListener(FONTS_CHANGED, sync);
    return () => {
      window.removeEventListener(THEME_CHANGED, sync);
      window.removeEventListener(FONTS_CHANGED, sync);
    };
  }, []);

  // Re-apply on mount: the inline bootstrap in the route document prevents the
  // flash, this keeps the app in step if the bootstrap did not run (e.g. storage
  // cleared).
  useEffect(() => {
    if (current) applyScheme(current);
  }, [current]);

  useEffect(() => {
    applyFontScale(scale);
  }, [scale]);

  // The inline bootstrap already replayed both faces before first paint; this is
  // the drift repair (storage cleared, a palette applied by another tab) and it
  // is also what resolves the mono face against the palette on a cold load.
  useEffect(() => {
    applyFonts();
  }, []);

  // Snap to the nearest step, so a value stored by an older build still steps
  // predictably instead of jumping to the middle of the range.
  const scaleIndex = useMemo(() => {
    let best = 0;
    for (let i = 0; i < FONT_SCALE_STEPS.length; i += 1) {
      if (Math.abs(FONT_SCALE_STEPS[i] - scale) < Math.abs(FONT_SCALE_STEPS[best] - scale)) best = i;
    }
    return best;
  }, [scale]);

  // The ref is the source of truth for stepping: two presses in one tick both
  // land, instead of the second reading a state value the first has not committed.
  const scaleRef = useRef(scale);
  const step = useCallback((delta: number) => {
    const from = scaleRef.current;
    let best = 0;
    for (let i = 0; i < FONT_SCALE_STEPS.length; i += 1) {
      if (Math.abs(FONT_SCALE_STEPS[i] - from) < Math.abs(FONT_SCALE_STEPS[best] - from)) best = i;
    }
    const next = Math.min(FONT_SCALE_STEPS.length - 1, Math.max(0, best + delta));
    const value = FONT_SCALE_STEPS[next];
    if (value === from) return;
    scaleRef.current = value;
    applyFontScale(value);
    saveFontScale(value);
    setScale(value);
  }, []);

  const chooseMode = useCallback((mode: AppMode) => {
    applyAppMode(mode);
    setAppMode(mode);
    setCurrent('');
  }, []);

  const chooseScheme = useCallback((id: string) => {
    applyScheme(id);
    setCurrent(id);
  }, []);

  // Neither of these closes a panel, for the same reason stepping the text size
  // does not: the new face *is* the preview, and a panel that shuts on every
  // change makes two faces impossible to compare.
  const chooseSans = useCallback((id: string) => {
    applySansFont(id);
    setSans(id);
  }, []);

  const chooseMono = useCallback((id: string) => {
    applyMonoFont(id);
    setMono(id);
  }, []);

  const label = current ? schemeLabel(current) : `Default (${appMode ?? 'system'})`;

  return { current, appMode, scale, scaleIndex, step, chooseMode, chooseScheme, sans, mono, chooseSans, chooseMono, label };
}

/**
 * The controls themselves.
 *
 * `showHeading` is the one difference between the two surfaces: the popover has
 * no title of its own, so it labels its first group `theme`; the modal's header
 * already says what the panel is, and a second `theme` under it would be the
 * same word twice.
 */
export function ThemeSections({
  onPick,
  showHeading = true,
  onEasterEgg,
}: {
  /** Called after a mode or a scheme is applied: those two close the panel. Text
   *  size and fonts never call it — the app behind the panel is their preview. */
  onPick?: () => void;
  showHeading?: boolean;
  /** Three taps on the "theme" label: the Omarchy shelf (`components/OmarchyModal`). */
  onEasterEgg?: () => void;
}) {
  const { current, appMode, scale, scaleIndex, step, chooseMode, chooseScheme, sans, mono, chooseSans, chooseMono } =
    useThemeSettings();
  // The label is also a button, and nothing on it says so — that is the egg.
  const { tap } = useEggTaps(onEasterEgg);

  const grouped = useMemo(() => {
    const dark: string[] = [];
    const light: string[] = [];
    for (const [id, scheme] of Object.entries(SCHEMES)) {
      (scheme.mode === 'light' ? light : dark).push(id);
    }
    return { dark: dark.sort(), light: light.sort() };
  }, []);

  return (
    <>
      {showHeading ? (
        <button
          type="button"
          onClick={tap}
          aria-label="theme"
          className="block w-full cursor-default px-2 pb-1 pt-2 text-left text-[0.625rem] text-muted-foreground"
        >
          theme
        </button>
      ) : null}
      <div className="grid grid-cols-3 gap-1">
        {(['light', 'dark', 'system'] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            onClick={() => {
              chooseMode(mode);
              onPick?.();
            }}
            title={mode === 'system' ? 'follow the device setting' : `the app's own ${mode} palette`}
            className={cn(
              'flex min-h-9 items-center justify-center gap-1 rounded-md border px-1.5 text-xs capitalize transition-colors',
              !current && appMode === mode ? 'border-primary/50 bg-accent' : 'border-transparent hover:bg-accent',
            )}
          >
            {!current && appMode === mode ? <Check className="h-3 w-3 shrink-0" /> : null}
            {mode}
          </button>
        ))}
      </div>

      <p className="px-2 pb-1 pt-3 text-[0.625rem] text-muted-foreground">text size</p>
      <div className="flex items-center gap-1 px-1">
        <button
          type="button"
          onClick={() => step(-1)}
          disabled={scaleIndex === 0}
          aria-label="smaller text"
          title="smaller text"
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border font-mono text-sm transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
        >
          −
        </button>
        <span className="min-w-0 flex-1 text-center font-mono text-xs tabular-nums text-muted-foreground">
          {Math.round(scale * 100)}%
        </span>
        <button
          type="button"
          onClick={() => step(1)}
          disabled={scaleIndex === FONT_SCALE_STEPS.length - 1}
          aria-label="larger text"
          title="larger text"
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border font-mono text-sm transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
        >
          +
        </button>
      </div>

      {/* Two native selects, the same shape as every other field in the app.
          `all` is the typeface for text, `code` the one for the monospaced things
          (code blocks, ids, counts, pills) — one control, not two, because one
          token draws all of them. The labels are sentence case and 10 px, the
          same tier as `text size` above. */}
      <p className="px-2 pb-1 pt-3 text-[0.625rem] text-muted-foreground">font</p>
      <div className="flex flex-col gap-1 px-1">
        <label className="flex items-center gap-2">
          <span className="w-8 shrink-0 text-[0.625rem] text-muted-foreground">all</span>
          <select
            value={sans}
            onChange={(event) => chooseSans(event.target.value)}
            title="the typeface for text"
            aria-label="font for all text"
            className="min-h-9 min-w-0 flex-1 rounded-md border border-border bg-background px-1.5 text-xs text-foreground"
          >
            {SANS_FONTS.map((font) => (
              <option key={font.id} value={font.id}>
                {font.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          <span className="w-8 shrink-0 text-[0.625rem] text-muted-foreground">code</span>
          <select
            value={mono}
            onChange={(event) => chooseMono(event.target.value)}
            title="the typeface for code, ids, counts and pills"
            aria-label="font for code"
            className="min-h-9 min-w-0 flex-1 rounded-md border border-border bg-background px-1.5 font-mono text-xs text-foreground"
          >
            {MONO_FONTS.map((font) => (
              <option key={font.id} value={font.id}>
                {font.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {(['dark', 'light'] as const).map((mode) => (
        <div key={mode}>
          <p className="px-2 pb-1 pt-2 text-[0.625rem] text-muted-foreground">{mode}</p>
          <div className="grid grid-cols-2 gap-1">
            {grouped[mode].map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  chooseScheme(id);
                  onPick?.();
                }}
                title={SCHEMES[id].label}
                className={cn(
                  'flex min-h-9 items-center gap-1.5 rounded-md border px-1.5 py-1 text-left text-xs transition-colors',
                  current === id ? 'border-primary/50 bg-accent' : 'border-transparent hover:bg-accent',
                )}
              >
                <ThemeGlyph id={id} className="h-3.5 w-3.5" />
                <span className="truncate">{SCHEMES[id].label}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}
