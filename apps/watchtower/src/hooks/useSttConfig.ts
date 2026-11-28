// Whether this gateway can transcribe at all.
//
// The microphone is a control that either works or cannot: dictation needs a key
// (or a local endpoint), and those come from the process environment, so the
// answer cannot change while the gateway is up. That is why this is a query with
// no refetch — one read per page load, cached for the life of the tab.
//
// The distinction that matters: `useDictation`'s `supported` answers "can this
// browser record" (a secure context, `MediaRecorder`, `getUserMedia`). This
// answers "will the gateway accept the clip". A microphone shown on a gateway
// with no key is a button whose only behaviour is a 503 — and the person cannot
// tell that from a broken microphone.
//
// `undefined` is "not asked yet", never "off": the control appears when the
// answer is in, which is a beat later and never a flip.
import { useQuery } from '@tanstack/react-query';

export interface SttConfig {
  enabled: boolean;
  model: string | null;
  maxSeconds: number | null;
}

/** Exported for the test: the four answers this has to give. */
export async function readSttConfig(): Promise<SttConfig> {
  // Tolerant on purpose: an older gateway, a proxy's HTML error page, or a body
  // that is not JSON all mean the same thing here — no dictation, no button.
  const off: SttConfig = { enabled: false, model: null, maxSeconds: null };
  try {
    const res = await fetch('/api/stt', { headers: { accept: 'application/json' } });
    if (!res.ok) return off;
    const text = await res.text();
    const parsed = text ? (JSON.parse(text) as Partial<SttConfig>) : null;
    if (typeof parsed?.enabled !== 'boolean') return off;
    return {
      enabled: parsed.enabled,
      model: typeof parsed.model === 'string' ? parsed.model : null,
      maxSeconds: typeof parsed.maxSeconds === 'number' ? parsed.maxSeconds : null,
    };
  } catch {
    return off;
  }
}

export function useSttConfig(): SttConfig | undefined {
  const { data } = useQuery({
    queryKey: ['stt'],
    queryFn: readSttConfig,
    // The environment cannot change under a running gateway; a re-read could
    // only agree with this or race it.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: false,
  });
  return data;
}
