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

export const MAX_VOICE_SECONDS = 120;
const WAV_RATE = 16000;

/**
 * Why voice can't start here, in words a person can act on; null when it can. Checked on tap rather than by
 * disabling the button, because a disabled button on a phone gives no explanation (no hover tooltips).
 */
export function voiceProblem(): string | null {
  if (typeof window === 'undefined') return 'Voice notes are not available here.';
  if (!window.isSecureContext) return 'Voice notes need a secure (https) connection. Open the app over https to use the mic.';
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    return 'This browser can’t record audio. Try the latest Chrome, Safari, Edge or Firefox.';
  }
  return null;
}

function pickMime(): string | undefined {
  const options = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/aac'];
  return options.find((m) => typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(m));
}

type AnyAudioContext = typeof AudioContext;
const AudioCtx = (): AnyAudioContext | undefined =>
  (window.AudioContext ?? (window as unknown as { webkitAudioContext?: AnyAudioContext }).webkitAudioContext);

/** Decodes whatever the browser recorded (WebM/Opus, MP4/AAC, Ogg) and re-encodes it as 16 kHz mono 16-bit WAV. */
export async function toWav16k(blob: Blob): Promise<Uint8Array> {
  const raw = await blob.arrayBuffer();
  const Off = window.OfflineAudioContext ?? (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
  let decoded: AudioBuffer;
  try {
    // decodeAudioData resamples to the context's rate, so an offline 16 kHz context gives us 16 kHz samples.
    const off = new Off(1, 1, WAV_RATE);
    decoded = await new Promise<AudioBuffer>((res, rej) => {
      const p = off.decodeAudioData(raw.slice(0), res, rej);
      if (p && typeof p.then === 'function') p.then(res, rej);
    });
  } catch {
    // Some Safari versions refuse a 16 kHz offline context; decode at the device rate and downsample below.
    const Ctor = AudioCtx();
    if (!Ctor) throw new Error('decode');
    const ac = new Ctor();
    try { decoded = await ac.decodeAudioData(raw.slice(0)); } finally { void ac.close().catch(() => undefined); }
  }
  // Mix down to mono.
  const len = decoded.length;
  const mono = new Float32Array(len);
  for (let c = 0; c < decoded.numberOfChannels; c++) {
    const ch = decoded.getChannelData(c);
    for (let i = 0; i < len; i++) mono[i] += ch[i] / decoded.numberOfChannels;
  }
  // Downsample (simple averaging) if the decoder didn't already.
  const ratio = decoded.sampleRate / WAV_RATE;
  const outLen = ratio > 1 ? Math.floor(len / ratio) : len;
  const pcm = new Int16Array(outLen);
  let peak = 0;
  for (let i = 0; i < outLen; i++) {
    let v: number;
    if (ratio > 1) {
      const a = Math.floor(i * ratio), b = Math.min(len, Math.floor((i + 1) * ratio));
      let sum = 0;
      for (let j = a; j < b; j++) sum += mono[j];
      v = sum / Math.max(1, b - a);
    } else v = mono[i];
    peak = Math.max(peak, Math.abs(v));
    pcm[i] = Math.max(-1, Math.min(1, v)) * 0x7fff;
  }
  // Quiet phone mics: bring speech up to a healthy level (never clips; silence stays silence).
  if (peak > 0.005 && peak < 0.5) {
    const gain = Math.min(8, 0.9 / peak);
    for (let i = 0; i < outLen; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(pcm[i] * gain)));
  }
  const rate = ratio > 1 ? WAV_RATE : decoded.sampleRate;
  const buf = new ArrayBuffer(44 + pcm.byteLength);
  const dv = new DataView(buf);
  const str = (o: number, t: string) => { for (let i = 0; i < t.length; i++) dv.setUint8(o + i, t.charCodeAt(i)); };
  str(0, 'RIFF'); dv.setUint32(4, 36 + pcm.byteLength, true); str(8, 'WAVE');
  str(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  str(36, 'data'); dv.setUint32(40, pcm.byteLength, true);
  new Int16Array(buf, 44).set(pcm);
  return new Uint8Array(buf);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export type VoiceState = 'idle' | 'starting' | 'recording' | 'paused' | 'transcribing' | 'error';

/**
 * Voice notes: the microphone is recorded with MediaRecorder (works in Chrome, Safari incl. iPhone, Edge,
 * Firefox and Android) while an analyser draws the live waveform from the same stream. On Send the audio is
 * converted to WAV and turned into text by the server (`transcribe`); the text is then sent to the assistant
 * like a typed message. Nothing is uploaded until Send; Cancel discards the recording.
 */
export function useVoice(transcribe: (wavBase64: string) => Promise<string>) {
  const [state, setState] = useState<VoiceState>('idle');
  const [error, setError] = useState<string | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [levels, setLevels] = useState<number[]>(() => Array(32).fill(0));
  const [canRetry, setCanRetry] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const stream = useRef<MediaStream | null>(null);
  const ctx = useRef<AudioContext | null>(null);
  const raf = useRef<number>(0);
  const timer = useRef<number>(0);
  const paused = useRef(false);
  const lastWav = useRef<string | null>(null);
  const run = useRef(0); // bumps on cancel so a late transcription result is ignored

  const release = useCallback(() => {
    cancelAnimationFrame(raf.current);
    window.clearInterval(timer.current);
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    void ctx.current?.close().catch(() => undefined);
    ctx.current = null;
  }, []);

  useEffect(() => () => {
    run.current++;
    try { if (recorder.current?.state !== 'inactive') recorder.current?.stop(); } catch { /* already stopped */ }
    release();
  }, [release]);

  const fail = useCallback((msg: string, retry = false) => {
    setError(msg);
    setCanRetry(retry);
    setState('error');
  }, []);

  const pause = useCallback(() => {
    const r = recorder.current;
    if (!r || r.state !== 'recording') return;
    try { r.pause(); } catch { /* some browsers can't pause; keep recording */ return; }
    paused.current = true;
    setLevels(Array(32).fill(0));
    setState('paused');
  }, []);

  const start = useCallback(async () => {
    const problem = voiceProblem();
    if (problem) { fail(problem); return; }
    setError(null);
    setCanRetry(false);
    lastWav.current = null;
    chunks.current = [];
    setSeconds(0);
    setState('starting');
    let s: MediaStream;
    try {
      s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch (e) {
      const name = (e as { name?: string })?.name;
      release();
      fail(name === 'NotAllowedError' || name === 'SecurityError'
        ? 'Microphone access is blocked. Allow the microphone for this site in your browser settings, then try again.'
        : name === 'NotFoundError' ? 'No microphone was found on this device.'
          : name === 'NotReadableError' ? 'The microphone is being used by another app. Close it and try again.'
            : 'Couldn’t start the microphone. Please try again.');
      return;
    }
    stream.current = s;
    try {
      const mime = pickMime();
      const r = mime ? new MediaRecorder(s, { mimeType: mime }) : new MediaRecorder(s);
      r.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.current.push(e.data); };
      recorder.current = r;
      r.start(250);
    } catch {
      release();
      fail('This browser can’t record audio. Try the latest Chrome, Safari, Edge or Firefox.');
      return;
    }
    // Waveform from the same stream (best effort: recording works even if this fails).
    try {
      const Ctor = AudioCtx();
      if (Ctor) {
        const ac = new Ctor();
        ctx.current = ac;
        void ac.resume?.();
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
      }
    } catch { /* no waveform */ }
    paused.current = false;
    navigator.vibrate?.(12);
    timer.current = window.setInterval(() => {
      if (paused.current) return;
      setSeconds((x) => {
        if (x + 1 >= MAX_VOICE_SECONDS) { window.setTimeout(pause, 0); setError(`Voice notes can be up to ${MAX_VOICE_SECONDS / 60} minutes. Press Send.`); }
        return Math.min(x + 1, MAX_VOICE_SECONDS);
      });
    }, 1000);
    setState('recording');
  }, [fail, pause, release]);

  const resume = useCallback(() => {
    const r = recorder.current;
    if (!r || r.state !== 'paused') return;
    try { r.resume(); } catch { return; }
    paused.current = false;
    setState('recording');
  }, []);

  const deliver = useCallback(async (wav64: string, id: number): Promise<string | null> => {
    setState('transcribing');
    setError(null);
    try {
      const text = (await transcribe(wav64)).trim();
      if (id !== run.current) return null;
      lastWav.current = null;
      setCanRetry(false);
      setState('idle');
      return text || null;
    } catch (e) {
      if (id !== run.current) return null;
      const err = e as { code?: string; message?: string };
      fail(err.code === 'unreadable_audio' ? (err.message ?? 'We couldn’t hear anything in that voice note.')
        : err.code === 'payload_too_large' ? 'That voice note is too long. Keep it under 2 minutes.'
          : err.message ?? 'Couldn’t turn your voice note into text. Please try again.', err.code !== 'unreadable_audio');
      return null;
    }
  }, [fail, transcribe]);

  /** Stops recording, transcribes on the server and resolves with the text (null if it failed or was cancelled). */
  const finish = useCallback(async (): Promise<string | null> => {
    const r = recorder.current;
    if (!r) return null;
    const id = ++run.current;
    const stopped = new Promise<void>((res) => { r.onstop = () => res(); });
    try { if (r.state !== 'inactive') r.stop(); } catch { /* ignore */ }
    await stopped;
    release();
    recorder.current = null;
    setLevels(Array(32).fill(0));
    const blob = new Blob(chunks.current, { type: r.mimeType || chunks.current[0]?.type || 'audio/webm' });
    chunks.current = [];
    if (blob.size < 800) { fail('That voice note was empty. Hold the mic a little closer and try again.'); return null; }
    setState('transcribing');
    let wav64: string;
    try {
      wav64 = bytesToBase64(await toWav16k(blob));
    } catch {
      fail('Couldn’t process that recording. Please try again.');
      return null;
    }
    lastWav.current = wav64;
    return deliver(wav64, id);
  }, [deliver, fail, release]);

  /** Sends the last recording again after a network or server error. */
  const retry = useCallback(async (): Promise<string | null> => {
    if (!lastWav.current) return null;
    return deliver(lastWav.current, ++run.current);
  }, [deliver]);

  const cancel = useCallback(() => {
    run.current++;
    const r = recorder.current;
    if (r) { r.onstop = null; try { if (r.state !== 'inactive') r.stop(); } catch { /* ignore */ } }
    recorder.current = null;
    chunks.current = [];
    lastWav.current = null;
    release();
    setLevels(Array(32).fill(0));
    setError(null);
    setCanRetry(false);
    setState('idle');
  }, [release]);

  return {
    state, error, seconds, levels, canRetry, start, pause, resume, finish, retry, cancel,
    dismissError: () => { setError(null); setCanRetry(false); lastWav.current = null; setState((s) => (s === 'error' ? 'idle' : s)); },
  };
}
