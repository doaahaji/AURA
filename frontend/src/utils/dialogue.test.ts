import test from 'node:test';
import assert from 'node:assert/strict';
import type { DialogueSpeaker, DialogueTurn } from '../types/dialogue';
import { MAX_AUDIO_BYTES } from './longcat';
import {
  buildDialogueFormData,
  buildDialogueManifestAndAudios,
  moveDialogueTurn,
  parseDialogueCompletedResult,
  pickNextTurnSpeakerId,
  removeSpeakerAndReassignTurns,
  validateDialogueReadiness,
} from './dialogue';

function makeDummyRef(name: string, sizeBytes = 100) {
  return {
    blob: new Blob(['audio-data'], { type: 'audio/wav' }),
    filename: name,
    objectUrl: `blob:${name}`,
    sizeBytes,
    mimeType: 'audio/wav',
    source: 'upload' as const,
  };
}

test('validateDialogueReadiness enforces >=2 distinct speakers, 2-100 lines, audio presence, 20 MiB limit, and strength range', () => {
  const s1: DialogueSpeaker = {
    id: 'spk-1',
    name: 'Alice',
    reference: makeDummyRef('alice.wav'),
    referenceTranscript: '',
  };
  const s2: DialogueSpeaker = {
    id: 'spk-2',
    name: 'Bob',
    reference: null,
    referenceTranscript: '',
  };

  const turns: DialogueTurn[] = [
    { id: 't1', speakerId: 'spk-1', targetText: 'Hello Bob', emotion: 'happiness', strength: '' },
    { id: 't2', speakerId: 'spk-2', targetText: 'Hi Alice', emotion: 'none', strength: '' },
  ];

  const missingBob = validateDialogueReadiness([s1, s2], turns);
  assert.equal(missingBob.valid, false);
  assert.match(missingBob.reason ?? '', /Bob/);

  const s2Ready: DialogueSpeaker = { ...s2, reference: makeDummyRef('bob.wav') };
  assert.deepEqual(validateDialogueReadiness([s1, s2Ready], turns), { valid: true, reason: null });

  // Must use at least two different speakers in lines
  const singleSpeakerTurns: DialogueTurn[] = [
    { id: 't1', speakerId: 'spk-1', targetText: 'Line 1', emotion: 'none', strength: '' },
    { id: 't2', speakerId: 'spk-1', targetText: 'Line 2', emotion: 'none', strength: '' },
  ];
  const singleSpeakerRes = validateDialogueReadiness([s1, s2Ready], singleSpeakerTurns);
  assert.equal(singleSpeakerRes.valid, false);
  assert.match(singleSpeakerRes.reason ?? '', /at least two different speakers/i);

  // Must have at least 2 lines
  const oneLineRes = validateDialogueReadiness([s1, s2Ready], [turns[0]]);
  assert.equal(oneLineRes.valid, false);

  // Rejects > 20 MiB reference
  const s2Oversized: DialogueSpeaker = {
    ...s2,
    reference: makeDummyRef('huge.wav', MAX_AUDIO_BYTES + 1),
  };
  const oversizedRes = validateDialogueReadiness([s1, s2Oversized], turns);
  assert.equal(oversizedRes.valid, false);
  assert.match(oversizedRes.reason ?? '', /20 MiB/);

  // Rejects invalid strength
  const badStrengthTurns: DialogueTurn[] = [
    { id: 't1', speakerId: 'spk-1', targetText: 'Hello', emotion: 'anger', strength: '5' },
    { id: 't2', speakerId: 'spk-2', targetText: 'Reply', emotion: 'none', strength: '' },
  ];
  assert.equal(validateDialogueReadiness([s1, s2Ready], badStrengthTurns).valid, false);
});

test('buildDialogueManifestAndAudios & buildDialogueFormData match SADC manifest and audios order', () => {
  const speakers: DialogueSpeaker[] = [
    {
      id: 'spk-1',
      name: 'Alice',
      reference: makeDummyRef('alice.wav'),
      referenceTranscript: '  Alice intro  ',
    },
    {
      id: 'spk-unused',
      name: 'Unused',
      reference: null,
      referenceTranscript: '',
    },
    {
      id: 'spk-2',
      name: 'Bob',
      reference: makeDummyRef('bob.wav'),
      referenceTranscript: '   ',
    },
  ];
  const turns: DialogueTurn[] = [
    {
      id: 't1',
      speakerId: 'spk-1',
      targetText: 'Wait, you finished it already?',
      emotion: 'surprise',
      strength: '1.25',
    },
    {
      id: 't2',
      speakerId: 'spk-2',
      targetText: 'Yes, I sent it to you this morning.',
      emotion: 'none',
      strength: '2.5',
    },
    {
      id: 't3',
      speakerId: 'spk-1',
      targetText: 'Amazing work!',
      emotion: 'happiness',
      strength: '',
    },
  ];

  const { manifest, orderedSpeakers } = buildDialogueManifestAndAudios(speakers, turns);
  assert.deepEqual(
    orderedSpeakers.map((s) => s.id),
    ['spk-1', 'spk-2']
  );
  assert.deepEqual(manifest, {
    speakers: [
      { id: 'spk-1', reference_transcript: 'Alice intro' },
      { id: 'spk-2', reference_transcript: '' },
    ],
    lines: [
      {
        speaker_id: 'spk-1',
        text: 'Wait, you finished it already?',
        emotion: 'surprise',
        strength: 1.25,
      },
      {
        speaker_id: 'spk-2',
        text: 'Yes, I sent it to you this morning.',
        emotion: 'none',
      },
      {
        speaker_id: 'spk-1',
        text: 'Amazing work!',
        emotion: 'happiness',
      },
    ],
  });

  const formData = buildDialogueFormData(speakers, turns);
  const manifestJson = formData.get('manifest');
  assert.equal(typeof manifestJson, 'string');
  assert.deepEqual(JSON.parse(manifestJson as string), manifest);

  const audios = formData.getAll('audios') as File[];
  assert.equal(audios.length, 2);
  assert.equal(audios[0].name, 'alice.wav');
  assert.equal(audios[1].name, 'bob.wav');
});

test('parseDialogueCompletedResult captures needs_review and optional segment details only when returned', () => {
  const speakers: DialogueSpeaker[] = [
    { id: 'spk-1', name: 'Host', reference: null, referenceTranscript: '' },
    { id: 'spk-2', name: 'Guest', reference: null, referenceTranscript: '' },
  ];

  const basic = parseDialogueCompletedResult(
    {
      job_id: 'dlg-1',
      status: 'succeeded',
      audio_url: '/v1/jobs/dlg-1/audio',
      duration_seconds: 5.2,
      needs_review: true,
    },
    speakers,
    'blob:dlg-1'
  );
  assert.equal(basic.needsReview, true);
  assert.equal(basic.durationSeconds, 5.2);
  assert.deepEqual(basic.segments, []);

  const detailed = parseDialogueCompletedResult(
    {
      job_id: 'dlg-2',
      status: 'succeeded',
      audio_url: '/v1/jobs/dlg-2/audio',
      duration_seconds: 6.1,
      route: 'sadc',
      needs_review: false,
      segments: [
        {
          index: 0,
          speaker_id: 'spk-1',
          duration_seconds: 3.0,
          emotion: 'surprise',
          route: 'longcat',
          needs_review: false,
        },
        {
          index: 1,
          speaker_id: 'spk-2',
          duration_seconds: 3.1,
          emotion: 'none',
          route: 'aldg',
          needs_review: true,
          whisper_transcript: 'Transcribed by Whisper.',
        },
      ],
    },
    speakers,
    'blob:dlg-2'
  );
  assert.equal(detailed.needsReview, false);
  assert.equal(detailed.segmentCount, 2);
  assert.equal(detailed.segments.length, 2);
  assert.equal(detailed.segments[0].speakerName, 'Host');
  assert.equal(detailed.segments[1].speakerName, 'Guest');
  assert.equal(detailed.segments[1].needsReview, true);
  assert.equal(detailed.segments[1].whisperTranscript, 'Transcribed by Whisper.');
});

test('moveDialogueTurn, removeSpeakerAndReassignTurns, and pickNextTurnSpeakerId preserve dialogue constraints', () => {
  const turns: DialogueTurn[] = [
    { id: 't1', speakerId: 's1', targetText: 'First', emotion: 'none', strength: '' },
    { id: 't2', speakerId: 's2', targetText: 'Second', emotion: 'none', strength: '' },
    { id: 't3', speakerId: 's1', targetText: 'Third', emotion: 'none', strength: '' },
  ];
  assert.deepEqual(
    moveDialogueTurn(turns, 0, 'down').map((t) => t.id),
    ['t2', 't1', 't3']
  );

  const speakers: DialogueSpeaker[] = [
    { id: 's1', name: 'S1', reference: makeDummyRef('1.wav'), referenceTranscript: '' },
    { id: 's2', name: 'S2', reference: makeDummyRef('2.wav'), referenceTranscript: '' },
    { id: 's3', name: 'S3', reference: makeDummyRef('3.wav'), referenceTranscript: '' },
  ];
  const removed = removeSpeakerAndReassignTurns(
    speakers,
    [{ id: 't1', speakerId: 's3', targetText: 'Hi', emotion: 'none', strength: '' }],
    's3'
  );
  assert.equal(removed.speakers.length, 2);
  assert.equal(removed.turns[0].speakerId, 's1');

  // Does not go below 2 speakers
  const keptTwo = removeSpeakerAndReassignTurns(removed.speakers, removed.turns, 's2');
  assert.equal(keptTwo.speakers.length, 2);

  assert.equal(
    pickNextTurnSpeakerId(removed.speakers, [
      { id: 't1', speakerId: 's1', targetText: '', emotion: 'none', strength: '' },
    ]),
    's2'
  );
});
