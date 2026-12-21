import { useCallback, useEffect, useRef, useState } from 'react';

export const MAX_FILE_BYTES = 6 * 1024 * 1024;
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export class FileProblem extends Error {}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(new FileProblem('Could not read the file.'));
    r.readAsDataURL(blob);
  });
}

async function loadImage(file: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } catch {
    throw new FileProblem('That image could not be opened. Try a JPEG or PNG.');
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

function drawScaled(img: HTMLImageElement, max: number, quality: number): string {
  const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return c.toDataURL('image/jpeg', quality);
}

export interface Prepared { kind: 'image' | 'pdf'; mime: string; base64: string; thumb?: string; bytes: number }

/**
 * Photos are downscaled to at most 1600 px and re-encoded as JPEG before upload (smaller, strips EXIF
 * location). PDFs are sent as they are, up to 6 MB.
 */
export async function prepareFile(file: File): Promise<Prepared> {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  if (isPdf) {
    if (file.size > MAX_FILE_BYTES) throw new FileProblem('PDFs can be up to 6 MB.');
    const url = await readAsDataUrl(file);
    return { kind: 'pdf', mime: 'application/pdf', base64: url.slice(url.indexOf(',') + 1), bytes: file.size };
  }
  if (!file.type.startsWith('image/')) throw new FileProblem('Choose a photo (JPEG, PNG, WebP) or a PDF.');
  if (file.size > 25 * 1024 * 1024) throw new FileProblem('That photo is too large.');
  const img = await loadImage(file);
  const full = drawScaled(img, 1600, 0.85);
  const thumb = drawScaled(img, 240, 0.7);
  const base64 = full.slice(full.indexOf(',') + 1);
  const bytes = Math.floor((base64.length * 3) / 4);
  if (bytes > MAX_FILE_BYTES) throw new FileProblem('That photo is too large even after resizing.');
  return { kind: 'image', mime: 'image/jpeg', base64, thumb, bytes };
}

export function fileSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// ---------------------------------------------------------------- voice

type SR = {
  lang: string; continuous: boolean; interimResults: boolean; start(): void; stop(): void; abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null;
};

function recognitionCtor(): (new () => SR) | null {
  const w = window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const voiceSupported = () => !!recognitionCtor() && !!navigator.mediaDevices?.getUserMedia;

export type VoiceState = 'idle' | 'starting' | 'recording' | 'paused' | 'error';

/**
 * Voice input: the microphone drives a live waveform, and the browser's speech recognition turns it into
 * text (in Chrome/Edge this is done by the browser vendor's service). The text is only sent when the
 * user presses Send; Cancel discards it.
 */
export function useVoice(lang: string) {
  const [state, setState] = useState<VoiceState>('idle');
  const [error, setError] = useState<string | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [transcript, setTranscript] = useState('');
  const [levels, setLevels] = useState<number[]>(() => Array(32).fill(0));
  const rec = useRef<SR | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const ctx = useRef<AudioContext | null>(null);
  const raf = useRef<number>(0);
  const timer = useRef<number>(0);
  const finalText = useRef('');
  const paused = useRef(false);
  const wanted = useRef(false);

  const teardown = useCallback(() => {
    wanted.current = false;
    cancelAnimationFrame(raf.current);
    window.clearInterval(timer.current);
    try { rec.current?.abort(); } catch { /* already stopped */ }
    rec.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    void ctx.current?.close().catch(() => undefined);
    ctx.current = null;
  }, []);

  useEffect(() => teardown, [teardown]);

  const startRecognition = useCallback(() => {
    const Ctor = recognitionCtor();
    if (!Ctor) return;
    const r = new Ctor();
    r.lang = lang;
    r.continuous = true;
    r.interimResults = true;
    r.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) finalText.current += `${res[0].transcript} `;
        else interim += res[0].transcript;
      }
      setTranscript((finalText.current + interim).trim());
    };
    r.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      setError(e.error === 'not-allowed' ? 'Microphone access was blocked. Allow it in your browser settings.'
        : e.error === 'network' ? 'Speech recognition needs an internet connection.' : 'Voice input stopped unexpectedly.');
      setState('error');
      teardown();
    };
    // Chrome ends recognition after a pause in speech; restart while the user is still recording.
    r.onend = () => {
      if (wanted.current && !paused.current) {
        try { r.start(); } catch { /* ignore */ }
      }
    };
    rec.current = r;
    r.start();
  }, [lang, teardown]);

  const start = useCallback(async () => {
    setError(null);
    setTranscript('');
    finalText.current = '';
    setSeconds(0);
    setState('starting');
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.current = s;
      const ac = new AudioContext();
      ctx.current = ac;
      const analyser = ac.createAnalyser();
      analyser.fftSize = 64;
      ac.createMediaStreamSource(s).connect(analyser);
      const buf = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteFrequencyData(buf);
        if (!paused.current) setLevels(Array.from(buf, (v) => v / 255));
        raf.current = requestAnimationFrame(tick);
      };
      tick();
      wanted.current = true;
      paused.current = false;
      startRecognition();
      timer.current = window.setInterval(() => !paused.current && setSeconds((x) => x + 1), 1000);
      setState('recording');
    } catch {
      setError('Microphone access was blocked or no microphone was found.');
      setState('error');
      teardown();
    }
  }, [startRecognition, teardown]);

  const pause = useCallback(() => {
    paused.current = true;
    try { rec.current?.stop(); } catch { /* ignore */ }
    setLevels(Array(32).fill(0));
    setState('paused');
  }, []);

  const resume = useCallback(() => {
    paused.current = false;
    try { rec.current?.start(); } catch { startRecognition(); }
    setState('recording');
  }, [startRecognition]);

  /** Stops and returns the text heard so far. */
  const finish = useCallback((): string => {
    const text = transcript.trim();
    teardown();
    setState('idle');
    return text;
  }, [transcript, teardown]);

  const cancel = useCallback(() => {
    teardown();
    setTranscript('');
    setState('idle');
  }, [teardown]);

  return { state, error, seconds, transcript, levels, start, pause, resume, finish, cancel, dismissError: () => { setError(null); setState('idle'); } };
}
