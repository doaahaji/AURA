import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getSoundCueSpec,
  playErrorSound,
  playSoundCue,
  playSuccessSound,
  scheduleSoundCue,
  unlockAudioCue,
  type AudioContextLike,
  type AudioParamLike,
} from './soundCue';

interface RecordedNote {
  type: OscillatorType;
  frequency: number;
  startAt: number;
  stopAt: number;
  peakGain: number;
}

function createFakeAudioContext(initialState: AudioContextState = 'running'): {
  ctx: AudioContextLike;
  notes: RecordedNote[];
  resumedCount: () => number;
} {
  const notes: RecordedNote[] = [];
  let resumeCalls = 0;
  let state = initialState;

  const makeParam = (onSet?: (value: number, time: number) => void): AudioParamLike => ({
    setValueAtTime: (value, time) => {
      onSet?.(value, time);
    },
    linearRampToValueAtTime: (value, time) => {
      onSet?.(value, time);
    },
    exponentialRampToValueAtTime: () => {},
  });

  const ctx: AudioContextLike = {
    currentTime: 10,
    get state() {
      return state;
    },
    destination: {},
    resume: async () => {
      resumeCalls += 1;
      state = 'running';
    },
    createOscillator: () => {
      const record: RecordedNote = {
        type: 'sine',
        frequency: 0,
        startAt: 0,
        stopAt: 0,
        peakGain: 0,
      };
      notes.push(record);
      return {
        get type() {
          return record.type;
        },
        set type(value: OscillatorType) {
          record.type = value;
        },
        frequency: makeParam((value) => {
          record.frequency = value;
        }),
        connect: () => {},
        start: (when = 0) => {
          record.startAt = when;
        },
        stop: (when = 0) => {
          record.stopAt = when;
        },
      };
    },
    createGain: () => ({
      gain: makeParam((value) => {
        const last = notes[notes.length - 1];
        if (last && value > last.peakGain) {
          last.peakGain = value;
        }
      }),
      connect: () => {},
    }),
  };

  return {
    ctx,
    notes,
    resumedCount: () => resumeCalls,
  };
}

test('success and error cue specs have distinct melodies and waveforms', () => {
  const success = getSoundCueSpec('success');
  const error = getSoundCueSpec('error');

  assert.equal(success.notes.length, 2);
  assert.equal(error.notes.length, 2);
  assert.ok(success.notes[1].frequencyHz > success.notes[0].frequencyHz);
  assert.ok(error.notes[1].frequencyHz < error.notes[0].frequencyHz);
  assert.notEqual(success.waveform, error.waveform);
});

test('scheduleSoundCue programs distinct oscillator frequencies for success vs error', () => {
  const successMock = createFakeAudioContext();
  scheduleSoundCue(successMock.ctx, 'success');
  assert.deepEqual(
    successMock.notes.map((n) => n.frequency),
    [523.25, 783.99]
  );
  assert.equal(successMock.notes[0].type, 'sine');
  assert.equal(successMock.notes[0].startAt, 10);

  const errorMock = createFakeAudioContext();
  scheduleSoundCue(errorMock.ctx, 'error');
  assert.deepEqual(
    errorMock.notes.map((n) => n.frequency),
    [329.63, 220.0]
  );
  assert.equal(errorMock.notes[0].type, 'triangle');
  assert.ok(errorMock.notes[1].startAt > errorMock.notes[0].startAt);
});

test('playSoundCue resumes suspended AudioContext before scheduling', async () => {
  const suspendedMock = createFakeAudioContext('suspended');
  playSoundCue('error', suspendedMock.ctx);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(suspendedMock.resumedCount(), 1);
  assert.deepEqual(
    suspendedMock.notes.map((n) => n.frequency),
    [329.63, 220.0]
  );
});

test('helpers safely no-op in non-browser Node environments', () => {
  assert.doesNotThrow(() => {
    unlockAudioCue();
    playSuccessSound();
    playErrorSound();
    playSoundCue('success', null);
  });
});
