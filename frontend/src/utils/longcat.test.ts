import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_AUDIO_BYTES,
  buildJobFormData,
  canSubmitJob,
  formatBytes,
  formatDuration,
  formatTimer,
  getEmotionDefaultPlaceholder,
  normalizeProxyPath,
  parseApiError,
  parseCompletedJobMeta,
  pickSupportedRecordingMimeType,
  validateAudioFile,
  validateRecordedBlob,
  validateStrength,
} from './longcat';

test('validateAudioFile accepts valid wav and mp3 within 20 MiB', () => {
  assert.equal(validateAudioFile({ name: 'voice.wav', size: 1024, type: 'audio/wav' }), null);
  assert.equal(validateAudioFile({ name: 'voice.MP3', size: 2048, type: 'audio/mpeg' }), null);
  assert.equal(validateAudioFile({ name: 'voice.wav', size: MAX_AUDIO_BYTES, type: '' }), null);
});

test('validateAudioFile rejects unsupported types, empty files, and >20 MiB files', () => {
  assert.match(
    validateAudioFile({ name: 'notes.txt', size: 100, type: 'text/plain' }) ?? '',
    /Unsupported file format/
  );
  assert.match(
    validateAudioFile({ name: 'clip.m4a', size: 100, type: 'audio/mp4' }) ?? '',
    /Unsupported file format/
  );
  assert.match(
    validateAudioFile({ name: 'empty.wav', size: 0, type: 'audio/wav' }) ?? '',
    /empty/
  );
  assert.match(
    validateAudioFile({ name: 'huge.wav', size: MAX_AUDIO_BYTES + 1, type: 'audio/wav' }) ?? '',
    /20 MiB/
  );
});

test('validateRecordedBlob enforces non-empty and 20 MiB limit', () => {
  assert.equal(validateRecordedBlob({ size: 5120, type: 'audio/webm' }), null);
  assert.match(validateRecordedBlob({ size: 0 }) ?? '', /no audio/);
  assert.match(validateRecordedBlob({ size: MAX_AUDIO_BYTES + 10 }) ?? '', /20 MiB/);
});

test('emotion placeholders match spec defaults', () => {
  assert.equal(getEmotionDefaultPlaceholder('none'), '');
  assert.equal(getEmotionDefaultPlaceholder('happiness'), '1.75');
  assert.equal(getEmotionDefaultPlaceholder('anger'), '2.0');
  assert.equal(getEmotionDefaultPlaceholder('sadness'), '2.0');
  assert.equal(getEmotionDefaultPlaceholder('surprise'), '1.25');
});

test('validateStrength enforces (0, 4] finite numbers when emotion is selected', () => {
  assert.deepEqual(validateStrength('none', '999'), { valid: true });
  assert.deepEqual(validateStrength('happiness', ''), { valid: true });
  assert.deepEqual(validateStrength('happiness', '  '), { valid: true });
  assert.deepEqual(validateStrength('happiness', '2.5'), { valid: true, value: 2.5 });
  assert.deepEqual(validateStrength('anger', '4'), { valid: true, value: 4 });
  assert.equal(validateStrength('anger', '0').valid, false);
  assert.equal(validateStrength('anger', '-1').valid, false);
  assert.equal(validateStrength('sadness', '4.01').valid, false);
  assert.equal(validateStrength('surprise', 'Infinity').valid, false);
  assert.equal(validateStrength('surprise', 'abc').valid, false);
});

test('canSubmitJob requires reference, nonempty target text within 6000 chars, valid strength, and idle state', () => {
  assert.equal(
    canSubmitJob({
      hasReference: true,
      targetText: 'Hello world',
      emotion: 'none',
      rawStrength: '',
      isBusy: false,
    }),
    true
  );
  assert.equal(
    canSubmitJob({
      hasReference: false,
      targetText: 'Hello world',
      emotion: 'none',
      rawStrength: '',
      isBusy: false,
    }),
    false
  );
  assert.equal(
    canSubmitJob({
      hasReference: true,
      targetText: '   ',
      emotion: 'none',
      rawStrength: '',
      isBusy: false,
    }),
    false
  );
  assert.equal(
    canSubmitJob({
      hasReference: true,
      targetText: 'Hello',
      emotion: 'happiness',
      rawStrength: '4.5',
      isBusy: false,
    }),
    false
  );
  assert.equal(
    canSubmitJob({
      hasReference: true,
      targetText: 'Hello',
      emotion: 'none',
      rawStrength: '',
      isBusy: true,
    }),
    false
  );
});

test('buildJobFormData omits blank transcript, none emotion, and blank strength', () => {
  const blob = new Blob(['test'], { type: 'audio/wav' });
  const fdNone = buildJobFormData({
    audio: blob,
    filename: 'ref.wav',
    targetText: 'Say hello',
    referenceTranscript: '   ',
    emotion: 'none',
    rawStrength: '2.5',
  });
  assert.equal(fdNone.get('target_text'), 'Say hello');
  assert.equal(fdNone.has('reference_transcript'), false);
  assert.equal(fdNone.has('emotion'), false);
  assert.equal(fdNone.has('strength'), false);

  const fdEmotionDefault = buildJobFormData({
    audio: blob,
    filename: 'ref.wav',
    targetText: 'Excited line',
    referenceTranscript: 'Original excerpt',
    emotion: 'surprise',
    rawStrength: '',
  });
  assert.equal(fdEmotionDefault.get('reference_transcript'), 'Original excerpt');
  assert.equal(fdEmotionDefault.get('emotion'), 'surprise');
  assert.equal(fdEmotionDefault.has('strength'), false);

  const fdEmotionCustom = buildJobFormData({
    audio: blob,
    filename: 'ref.wav',
    targetText: 'Angry line',
    referenceTranscript: '',
    emotion: 'anger',
    rawStrength: '3.25',
  });
  assert.equal(fdEmotionCustom.get('emotion'), 'anger');
  assert.equal(fdEmotionCustom.get('strength'), '3.25');
});

test('normalizeProxyPath routes /v1/... through /api without duplicating /api', () => {
  assert.equal(normalizeProxyPath('/v1/jobs/abc/audio'), '/api/v1/jobs/abc/audio');
  assert.equal(normalizeProxyPath('v1/jobs/abc/audio'), '/api/v1/jobs/abc/audio');
  assert.equal(normalizeProxyPath('/api/v1/jobs/abc/audio'), '/api/v1/jobs/abc/audio');
});

test('pickSupportedRecordingMimeType selects first supported format', () => {
  assert.equal(
    pickSupportedRecordingMimeType((mime) => mime === 'audio/ogg;codecs=opus'),
    'audio/ogg;codecs=opus'
  );
  assert.equal(
    pickSupportedRecordingMimeType((mime) => mime === 'audio/mp4'),
    'audio/mp4'
  );
  assert.equal(pickSupportedRecordingMimeType(() => false), undefined);
});

test('formatting helpers format timer, bytes, and durations cleanly', () => {
  assert.equal(formatTimer(0), '00:00');
  assert.equal(formatTimer(12), '00:12');
  assert.equal(formatTimer(75), '01:15');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatDuration(4.82), '4.82s');
  assert.equal(formatDuration(null), '—');
});

test('parseApiError handles 401, 429 queue full, and 503 backend unavailable', () => {
  assert.match(parseApiError(401, { detail: 'Invalid token' }), /Unauthorized request/);
  assert.match(parseApiError(429, { detail: 'GPU queue is full' }), /GPU queue is full/);
  assert.match(parseApiError(503, ''), /Backend unavailable/);
});

test('parseCompletedJobMeta extracts duration, route, segment count, emotion, and whisper transcript only when blank', () => {
  const resultWithWhisper = parseCompletedJobMeta(
    {
      job_id: 'job_123',
      status: 'succeeded',
      duration_seconds: 6.4,
      route: 'aldg',
      segment_count: 3,
      emotion: 'happiness',
      reference_transcript: 'Hello from whisper',
    },
    true,
    'happiness',
    'blob:123'
  );
  assert.equal(resultWithWhisper.durationSeconds, 6.4);
  assert.equal(resultWithWhisper.route, 'aldg');
  assert.equal(resultWithWhisper.segmentCount, 3);
  assert.equal(resultWithWhisper.emotion, 'happiness');
  assert.equal(resultWithWhisper.whisperTranscript, 'Hello from whisper');

  const resultWithManual = parseCompletedJobMeta(
    {
      job_id: 'job_456',
      status: 'succeeded',
      duration: 2.1,
      route: 'longcat',
      segments: 1,
      reference_transcript: 'Manual text echoed',
    },
    false,
    'none',
    'blob:456'
  );
  assert.equal(resultWithManual.durationSeconds, 2.1);
  assert.equal(resultWithManual.route, 'longcat');
  assert.equal(resultWithManual.segmentCount, 1);
  assert.equal(resultWithManual.emotion, null);
  assert.equal(resultWithManual.whisperTranscript, null);
});
