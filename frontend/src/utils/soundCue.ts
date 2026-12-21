export type SoundCueKind = 'success' | 'error';

export interface SoundCueNote {
  frequencyHz: number;
  delaySec: number;
  durationSec: number;
}

export interface SoundCueSpec {
  kind: SoundCueKind;
  waveform: OscillatorType;
  peakGain: number;
  notes: readonly SoundCueNote[];
}

const SOUND_CUE_SPECS: Record<SoundCueKind, SoundCueSpec> = {
  success: {
    kind: 'success',
    waveform: 'sine',
    peakGain: 0.12,
    notes: [
      { frequencyHz: 523.25, delaySec: 0, durationSec: 0.14 },
      { frequencyHz: 783.99, delaySec: 0.11, durationSec: 0.24 },
    ],
  },
  error: {
    kind: 'error',
    waveform: 'triangle',
    peakGain: 0.14,
    notes: [
      { frequencyHz: 329.63, delaySec: 0, durationSec: 0.16 },
      { frequencyHz: 220.0, delaySec: 0.14, durationSec: 0.26 },
    ],
  },
};

export interface AudioParamLike {
  setValueAtTime: (value: number, startTime: number) => void;
  linearRampToValueAtTime: (value: number, endTime: number) => void;
  exponentialRampToValueAtTime: (value: number, endTime: number) => void;
}

export interface OscillatorNodeLike {
  type: OscillatorType;
  frequency: AudioParamLike;
  connect: (destination: unknown) => void;
  start: (when?: number) => void;
  stop: (when?: number) => void;
}

export interface GainNodeLike {
  gain: AudioParamLike;
  connect: (destination: unknown) => void;
}

export interface AudioContextLike {
  readonly currentTime: number;
  readonly state: AudioContextState;
  readonly destination: unknown;
  resume?: () => Promise<void>;
  createOscillator: () => OscillatorNodeLike;
  createGain: () => GainNodeLike;
}

let sharedContext: AudioContextLike | null = null;

export function getSoundCueSpec(kind: SoundCueKind): SoundCueSpec {
  return SOUND_CUE_SPECS[kind];
}

function resolveAudioContextConstructor(): (new () => AudioContextLike) | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const win = window as unknown as {
    AudioContext?: new () => AudioContextLike;
    webkitAudioContext?: new () => AudioContextLike;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function getSharedAudioContext(): AudioContextLike | null {
  if (sharedContext && sharedContext.state !== 'closed') {
    return sharedContext;
  }
  const Ctor = resolveAudioContextConstructor();
  if (!Ctor) {
    return null;
  }
  try {
    sharedContext = new Ctor();
    return sharedContext;
  } catch {
    return null;
  }
}

export function unlockAudioCue(): void {
  const ctx = getSharedAudioContext();
  if (!ctx) {
    return;
  }
  if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
    try {
      void ctx.resume().catch(() => {
        // Ignore autoplay policy rejection if called outside a gesture
      });
    } catch {
      // Ignore Web Audio resume errors
    }
  }
}

export function scheduleSoundCue(ctx: AudioContextLike, kind: SoundCueKind): void {
  const spec = getSoundCueSpec(kind);
  const baseTime = ctx.currentTime;

  for (const note of spec.notes) {
    const startAt = baseTime + note.delaySec;
    const attackAt = startAt + 0.015;
    const stopAt = startAt + note.durationSec;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = spec.waveform;
    osc.frequency.setValueAtTime(note.frequencyHz, startAt);

    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.linearRampToValueAtTime(spec.peakGain, attackAt);
    gain.gain.exponentialRampToValueAtTime(0.0001, stopAt);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(startAt);
    osc.stop(stopAt + 0.01);
  }
}

export function playSoundCue(
  kind: SoundCueKind,
  contextOverride?: AudioContextLike | null
): void {
  const ctx =
    contextOverride !== undefined ? contextOverride : getSharedAudioContext();
  if (!ctx || ctx.state === 'closed') {
    return;
  }
  try {
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      void ctx
        .resume()
        .then(() => {
          scheduleSoundCue(ctx, kind);
        })
        .catch(() => {
          // Ignore blocked audio playback
        });
      return;
    }
    scheduleSoundCue(ctx, kind);
  } catch {
    // Never break UI workflows if Web Audio fails
  }
}

export function playSuccessSound(): void {
  playSoundCue('success');
}

export function playErrorSound(): void {
  playSoundCue('error');
}
