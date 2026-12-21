import type { EmotionId, JobStatus, ReferenceAudioState } from '../types/longcat';

export interface DialogueSpeaker {
  id: string;
  name: string;
  reference: ReferenceAudioState | null;
  referenceTranscript: string;
}

export interface DialogueTurn {
  id: string;
  speakerId: string;
  targetText: string;
  emotion: EmotionId;
  strength: string;
}

export interface DialogueManifestSpeaker {
  id: string;
  reference_transcript: string;
}

export interface DialogueManifestLine {
  speaker_id: string;
  text: string;
  emotion: EmotionId;
  strength?: number;
}

export interface DialogueManifest {
  speakers: DialogueManifestSpeaker[];
  lines: DialogueManifestLine[];
}

export interface DialogueSegmentDetail {
  index: number;
  speakerName: string | null;
  durationSeconds: number | null;
  emotion: string | null;
  route: string | null;
  needsReview: boolean;
  whisperTranscript: string | null;
}

export interface DialogueJobProgress {
  jobId: string | null;
  jobStatus: JobStatus | null;
  phase: 'submitting' | 'polling';
}

export interface DialogueCompletedResult {
  jobId: string;
  audioObjectUrl: string;
  downloadFilename: string;
  durationSeconds: number | null;
  segmentCount: number | null;
  route: string | null;
  needsReview: boolean;
  segments: DialogueSegmentDetail[];
}
