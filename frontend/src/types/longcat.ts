export type EmotionId = 'none' | 'happiness' | 'anger' | 'sadness' | 'surprise';

export type ApiEmotion = Exclude<EmotionId, 'none'>;

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export type GenerationRoute = 'longcat' | 'aldg';

export interface ReferenceAudioState {
  blob: Blob;
  filename: string;
  objectUrl: string;
  sizeBytes: number;
  mimeType: string;
  source: 'upload' | 'recording';
}

export interface JobCreateResponse {
  job_id: string;
  status: JobStatus;
  status_url?: string;
}

export interface DialogueBackendSegment {
  index?: number;
  line_index?: number;
  speaker_id?: string | null;
  speaker?: string | null;
  duration?: number | null;
  duration_seconds?: number | null;
  emotion?: string | null;
  strength?: number | null;
  route?: string | null;
  needs_review?: boolean | null;
  text?: string | null;
  reference_transcript?: string | null;
  whisper_transcript?: string | null;
}

export interface JobStatusResponse {
  job_id: string;
  status: JobStatus;
  status_url?: string;
  audio_url?: string;
  error?: string | null;
  detail?: string | null;
  message?: string | null;
  duration?: number | null;
  duration_seconds?: number | null;
  audio_duration_seconds?: number | null;
  emotion?: string | null;
  strength?: number | null;
  segment_count?: number | null;
  segments?: number | DialogueBackendSegment[] | null;
  segment_details?: DialogueBackendSegment[] | null;
  lines?: DialogueBackendSegment[] | null;
  num_segments?: number | null;
  route?: string | null;
  needs_review?: boolean | null;
  reference_transcript?: string | null;
  transcribed_reference?: string | null;
  whisper_transcript?: string | null;
}

export interface CompletedJobResult {
  jobId: string;
  audioObjectUrl: string;
  downloadFilename: string;
  durationSeconds: number | null;
  emotion: ApiEmotion | null;
  strength: number | null;
  segmentCount: number | null;
  route: GenerationRoute | string | null;
  whisperTranscript: string | null;
}
