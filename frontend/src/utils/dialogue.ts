import type {
  DialogueCompletedResult,
  DialogueManifest,
  DialogueSegmentDetail,
  DialogueSpeaker,
  DialogueTurn,
} from '../types/dialogue';
import type { DialogueBackendSegment, JobStatusResponse } from '../types/longcat';
import {
  MAX_AUDIO_BYTES,
  MAX_TARGET_TEXT_LENGTH,
  formatBytes,
  validateStrength,
} from './longcat';

export const MIN_DIALOGUE_SPEAKERS = 2;
export const MAX_DIALOGUE_SPEAKERS = 10;
export const MIN_DIALOGUE_LINES = 2;
export const MAX_DIALOGUE_LINES = 100;

export interface DialogueReadiness {
  valid: boolean;
  reason: string | null;
}

export function validateDialogueReadiness(
  speakers: readonly DialogueSpeaker[],
  turns: readonly DialogueTurn[]
): DialogueReadiness {
  if (speakers.length < MIN_DIALOGUE_SPEAKERS) {
    return {
      valid: false,
      reason: `Add at least ${MIN_DIALOGUE_SPEAKERS} speakers to generate a dialogue.`,
    };
  }

  if (speakers.length > MAX_DIALOGUE_SPEAKERS) {
    return {
      valid: false,
      reason: `Dialogue supports at most ${MAX_DIALOGUE_SPEAKERS} speakers.`,
    };
  }

  if (turns.length < MIN_DIALOGUE_LINES) {
    return {
      valid: false,
      reason: `Add at least ${MIN_DIALOGUE_LINES} dialogue lines (2–${MAX_DIALOGUE_LINES} allowed).`,
    };
  }

  if (turns.length > MAX_DIALOGUE_LINES) {
    return {
      valid: false,
      reason: `Dialogue supports at most ${MAX_DIALOGUE_LINES} lines.`,
    };
  }

  const speakerMap = new Map(speakers.map((s) => [s.id, s]));
  const usedSpeakerIds = new Set<string>();
  const missingAudioNames: string[] = [];
  const oversizedAudioNames: string[] = [];

  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    const speaker = speakerMap.get(turn.speakerId);
    if (!speaker) {
      return {
        valid: false,
        reason: `Line ${i + 1} must be assigned to a speaker.`,
      };
    }
    usedSpeakerIds.add(speaker.id);
    const label = speaker.name.trim() || `Speaker ${speakers.indexOf(speaker) + 1}`;

    if (!speaker.reference) {
      if (!missingAudioNames.includes(label)) {
        missingAudioNames.push(label);
      }
    } else if (speaker.reference.sizeBytes > MAX_AUDIO_BYTES) {
      if (!oversizedAudioNames.includes(label)) {
        oversizedAudioNames.push(`${label} (${formatBytes(speaker.reference.sizeBytes)})`);
      }
    }
  }

  if (usedSpeakerIds.size < MIN_DIALOGUE_SPEAKERS) {
    return {
      valid: false,
      reason: 'Use at least two different speakers across the dialogue lines.',
    };
  }

  if (usedSpeakerIds.size > MAX_DIALOGUE_SPEAKERS) {
    return {
      valid: false,
      reason: `Dialogue supports at most ${MAX_DIALOGUE_SPEAKERS} speakers.`,
    };
  }

  if (missingAudioNames.length > 0) {
    return {
      valid: false,
      reason: `Add a reference voice for ${missingAudioNames.join(', ')}.`,
    };
  }

  if (oversizedAudioNames.length > 0) {
    return {
      valid: false,
      reason: `Reference audio exceeds the 20 MiB limit for ${oversizedAudioNames.join(', ')}.`,
    };
  }

  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    const trimmed = turn.targetText.trim();
    if (trimmed.length === 0) {
      return {
        valid: false,
        reason: `Enter target text for line ${i + 1}.`,
      };
    }
    if (turn.targetText.length > MAX_TARGET_TEXT_LENGTH) {
      return {
        valid: false,
        reason: `Line ${i + 1} exceeds the ${MAX_TARGET_TEXT_LENGTH.toLocaleString()}-character limit.`,
      };
    }
    const strengthCheck = validateStrength(turn.emotion, turn.strength);
    if (!strengthCheck.valid) {
      return {
        valid: false,
        reason: `Line ${i + 1}: ${strengthCheck.error}`,
      };
    }
  }

  return { valid: true, reason: null };
}

export function buildDialogueManifestAndAudios(
  speakers: readonly DialogueSpeaker[],
  turns: readonly DialogueTurn[]
): {
  manifest: DialogueManifest;
  orderedSpeakers: DialogueSpeaker[];
} {
  const usedIds = new Set(turns.map((turn) => turn.speakerId));
  const orderedSpeakers = speakers.filter(
    (speaker) => usedIds.has(speaker.id) && speaker.reference !== null
  );

  const manifest: DialogueManifest = {
    speakers: orderedSpeakers.map((speaker) => ({
      id: speaker.id,
      reference_transcript: speaker.referenceTranscript.trim(),
    })),
    lines: turns.map((turn) => {
      const baseLine = {
        speaker_id: turn.speakerId,
        text: turn.targetText,
        emotion: turn.emotion,
      };
      if (turn.emotion === 'none') {
        return baseLine;
      }
      const strengthCheck = validateStrength(turn.emotion, turn.strength);
      if (strengthCheck.valid && strengthCheck.value !== undefined) {
        return {
          ...baseLine,
          strength: strengthCheck.value,
        };
      }
      return baseLine;
    }),
  };

  return { manifest, orderedSpeakers };
}

export function buildDialogueFormData(
  speakers: readonly DialogueSpeaker[],
  turns: readonly DialogueTurn[]
): FormData {
  const { manifest, orderedSpeakers } = buildDialogueManifestAndAudios(speakers, turns);
  const formData = new FormData();
  formData.append('manifest', JSON.stringify(manifest));

  for (const speaker of orderedSpeakers) {
    if (!speaker.reference) {
      throw new Error(`Missing reference audio for speaker ${speaker.id}.`);
    }
    formData.append('audios', speaker.reference.blob, speaker.reference.filename);
  }

  return formData;
}

export function parseDialogueCompletedResult(
  job: JobStatusResponse,
  speakers: readonly DialogueSpeaker[],
  audioObjectUrl: string
): DialogueCompletedResult {
  const durationRaw =
    job.duration_seconds ?? job.duration ?? job.audio_duration_seconds ?? null;
  const durationSeconds =
    typeof durationRaw === 'number' && Number.isFinite(durationRaw) ? durationRaw : null;

  const rawSegmentArray: DialogueBackendSegment[] = Array.isArray(job.segments)
    ? job.segments
    : Array.isArray(job.segment_details)
      ? job.segment_details
      : Array.isArray(job.lines)
        ? job.lines
        : [];

  const segCountRaw =
    job.segment_count ??
    (typeof job.segments === 'number' ? job.segments : null) ??
    job.num_segments ??
    (rawSegmentArray.length > 0 ? rawSegmentArray.length : null);
  const segmentCount =
    typeof segCountRaw === 'number' && Number.isFinite(segCountRaw) ? segCountRaw : null;

  const route =
    typeof job.route === 'string' && job.route.trim() ? job.route.trim() : null;

  const speakerNameById = new Map(
    speakers.map((s, idx) => [s.id, s.name.trim() || `Speaker ${idx + 1}`])
  );

  const segments: DialogueSegmentDetail[] = rawSegmentArray.map((seg, idx) => {
    const segDurationRaw = seg.duration_seconds ?? seg.duration ?? null;
    const segDuration =
      typeof segDurationRaw === 'number' && Number.isFinite(segDurationRaw)
        ? segDurationRaw
        : null;
    const speakerFromId = seg.speaker_id ? speakerNameById.get(seg.speaker_id) ?? seg.speaker_id : null;
    const speakerName =
      typeof seg.speaker === 'string' && seg.speaker.trim()
        ? seg.speaker.trim()
        : speakerFromId;
    const whisperRaw = seg.whisper_transcript ?? seg.reference_transcript ?? null;
    const whisperTranscript =
      typeof whisperRaw === 'string' && whisperRaw.trim() ? whisperRaw.trim() : null;

    return {
      index:
        typeof seg.line_index === 'number'
          ? seg.line_index
          : typeof seg.index === 'number'
            ? seg.index
            : idx,
      speakerName,
      durationSeconds: segDuration,
      emotion:
        typeof seg.emotion === 'string' && seg.emotion.trim() && seg.emotion !== 'none'
          ? seg.emotion.trim()
          : null,
      route: typeof seg.route === 'string' && seg.route.trim() ? seg.route.trim() : null,
      needsReview: Boolean(seg.needs_review),
      whisperTranscript,
    };
  });

  return {
    jobId: job.job_id,
    audioObjectUrl,
    downloadFilename: `longcat-dialogue-${job.job_id}.wav`,
    durationSeconds,
    segmentCount,
    route,
    needsReview: Boolean(job.needs_review),
    segments,
  };
}

export function moveDialogueTurn(
  turns: readonly DialogueTurn[],
  index: number,
  direction: 'up' | 'down'
): DialogueTurn[] {
  const targetIndex = direction === 'up' ? index - 1 : index + 1;
  if (
    index < 0 ||
    index >= turns.length ||
    targetIndex < 0 ||
    targetIndex >= turns.length
  ) {
    return [...turns];
  }
  const next = [...turns];
  const [item] = next.splice(index, 1);
  next.splice(targetIndex, 0, item);
  return next;
}

export function removeSpeakerAndReassignTurns(
  speakers: readonly DialogueSpeaker[],
  turns: readonly DialogueTurn[],
  speakerIdToRemove: string
): { speakers: DialogueSpeaker[]; turns: DialogueTurn[] } {
  if (speakers.length <= MIN_DIALOGUE_SPEAKERS) {
    return { speakers: [...speakers], turns: [...turns] };
  }
  const nextSpeakers = speakers.filter((s) => s.id !== speakerIdToRemove);
  const fallbackSpeakerId = nextSpeakers[0]?.id ?? '';
  const nextTurns = turns.map((turn) =>
    turn.speakerId === speakerIdToRemove
      ? { ...turn, speakerId: fallbackSpeakerId }
      : turn
  );
  return { speakers: nextSpeakers, turns: nextTurns };
}

export function pickNextTurnSpeakerId(
  speakers: readonly DialogueSpeaker[],
  turns: readonly DialogueTurn[]
): string {
  if (speakers.length === 0) {
    return '';
  }
  if (turns.length === 0) {
    return speakers[0].id;
  }
  const lastSpeakerId = turns[turns.length - 1].speakerId;
  const lastIndex = speakers.findIndex((s) => s.id === lastSpeakerId);
  if (lastIndex === -1) {
    return speakers[0].id;
  }
  return speakers[(lastIndex + 1) % speakers.length].id;
}
