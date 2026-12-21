import type {
  ApiEmotion,
  CompletedJobResult,
  EmotionId,
  JobStatusResponse,
} from '../types/longcat';

export const MAX_AUDIO_BYTES = 20 * 1024 * 1024; // 20 MiB
export const MAX_TARGET_TEXT_LENGTH = 6000;
export const MAX_STRENGTH = 4;
export const POLL_INTERVAL_MS = 2000;

export interface EmotionDefinition {
  id: EmotionId;
  label: string;
  defaultStrength?: number;
}

export const EMOTION_OPTIONS: readonly EmotionDefinition[] = [
  { id: 'none', label: 'None' },
  { id: 'happiness', label: 'Happiness', defaultStrength: 1.75 },
  { id: 'anger', label: 'Anger', defaultStrength: 2.0 },
  { id: 'sadness', label: 'Sadness', defaultStrength: 2.0 },
  { id: 'surprise', label: 'Surprise', defaultStrength: 1.25 },
] as const;

export const EMOTION_DEFAULT_STRENGTH: Record<ApiEmotion, number> = {
  happiness: 1.75,
  anger: 2.0,
  sadness: 2.0,
  surprise: 1.25,
};

const ALLOWED_UPLOAD_EXTENSIONS = new Set(['.wav', '.mp3']);
const ALLOWED_UPLOAD_MIME_TYPES = new Set([
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/vnd.wave',
  'audio/mpeg',
  'audio/mp3',
  'audio/x-mpeg-3',
  'audio/mpeg3',
]);

const RECORDING_MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/ogg',
  'audio/mp4;codecs=mp4a.40.2',
  'audio/mp4',
] as const;

export function getEmotionDefaultPlaceholder(emotion: EmotionId): string {
  if (emotion === 'none') {
    return '';
  }
  const value = EMOTION_DEFAULT_STRENGTH[emotion];
  return Number.isInteger(value) ? value.toFixed(1) : String(value);
}

export function getEmotionLabel(emotion: EmotionId | string | null | undefined): string {
  if (!emotion) {
    return 'None';
  }
  const found = EMOTION_OPTIONS.find((item) => item.id === emotion.toLowerCase());
  return found ? found.label : emotion;
}

export function validateAudioFile(file: {
  name: string;
  size: number;
  type?: string;
}): string | null {
  const nameLower = file.name.trim().toLowerCase();
  const extMatch = nameLower.match(/\.[a-z0-9]+$/);
  const ext = extMatch ? extMatch[0] : '';
  const mime = (file.type ?? '').toLowerCase().split(';')[0].trim();

  const hasAllowedExtension = ALLOWED_UPLOAD_EXTENSIONS.has(ext);
  const hasAllowedMime = mime !== '' && ALLOWED_UPLOAD_MIME_TYPES.has(mime);

  if (!hasAllowedExtension && !hasAllowedMime) {
    return 'Unsupported file format. Please upload a WAV (.wav) or MP3 (.mp3) audio file.';
  }

  if (ext !== '' && !hasAllowedExtension) {
    return 'Unsupported file format. Please upload a WAV (.wav) or MP3 (.mp3) audio file.';
  }

  if (file.size <= 0) {
    return 'The selected audio file is empty. Please choose a valid WAV or MP3 recording.';
  }

  if (file.size > MAX_AUDIO_BYTES) {
    return `Audio file exceeds the 20 MiB backend limit (${formatBytes(file.size)}). Please trim it and try again.`;
  }

  return null;
}

export function validateRecordedBlob(blob: { size: number; type?: string }): string | null {
  if (blob.size <= 0) {
    return 'The recording captured no audio. Please check your microphone and record again.';
  }

  if (blob.size > MAX_AUDIO_BYTES) {
    return `Recording exceeds the 20 MiB backend limit (${formatBytes(blob.size)}). Please record a shorter excerpt (the backend uses up to the first 12 seconds).`;
  }

  return null;
}

export interface StrengthValidation {
  valid: boolean;
  value?: number;
  error?: string;
}

export function validateStrength(emotion: EmotionId, rawStrength: string): StrengthValidation {
  if (emotion === 'none') {
    return { valid: true };
  }

  const trimmed = rawStrength.trim();
  if (trimmed === '') {
    return { valid: true };
  }

  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return {
      valid: false,
      error: 'Emotion strength must be a valid finite number.',
    };
  }

  if (parsed <= 0 || parsed > MAX_STRENGTH) {
    return {
      valid: false,
      error: `Emotion strength must be greater than 0 and at most ${MAX_STRENGTH}.`,
    };
  }

  return { valid: true, value: parsed };
}

export function canSubmitJob(params: {
  hasReference: boolean;
  targetText: string;
  emotion: EmotionId;
  rawStrength: string;
  isBusy: boolean;
}): boolean {
  if (params.isBusy) {
    return false;
  }
  if (!params.hasReference) {
    return false;
  }
  const trimmedText = params.targetText.trim();
  if (trimmedText.length === 0 || params.targetText.length > MAX_TARGET_TEXT_LENGTH) {
    return false;
  }
  const strengthCheck = validateStrength(params.emotion, params.rawStrength);
  return strengthCheck.valid;
}

export function buildJobFormData(params: {
  audio: Blob;
  filename: string;
  targetText: string;
  referenceTranscript: string;
  emotion: EmotionId;
  rawStrength: string;
}): FormData {
  const formData = new FormData();
  formData.append('audio', params.audio, params.filename);
  formData.append('target_text', params.targetText);

  const trimmedTranscript = params.referenceTranscript.trim();
  if (trimmedTranscript.length > 0) {
    formData.append('reference_transcript', trimmedTranscript);
  }

  if (params.emotion !== 'none') {
    formData.append('emotion', params.emotion);
    const strengthCheck = validateStrength(params.emotion, params.rawStrength);
    if (strengthCheck.valid && strengthCheck.value !== undefined) {
      formData.append('strength', String(strengthCheck.value));
    }
  }

  return formData;
}

export function normalizeProxyPath(apiPath: string): string {
  const trimmed = apiPath.trim();
  if (trimmed === '') {
    return '/api';
  }
  if (trimmed.startsWith('/api/')) {
    return trimmed;
  }
  if (trimmed === '/api') {
    return '/api';
  }
  if (trimmed.startsWith('/')) {
    return `/api${trimmed}`;
  }
  return `/api/${trimmed}`;
}

export function pickSupportedRecordingMimeType(
  isTypeSupported?: (mimeType: string) => boolean
): string | undefined {
  if (typeof isTypeSupported !== 'function') {
    return undefined;
  }
  for (const candidate of RECORDING_MIME_CANDIDATES) {
    if (isTypeSupported(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export function recordingExtensionFromMimeType(mimeType: string | undefined): string {
  const lower = (mimeType ?? '').toLowerCase();
  if (lower.includes('ogg')) {
    return 'ogg';
  }
  if (lower.includes('mp4')) {
    return 'mp4';
  }
  return 'webm';
}

export function formatTimer(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) {
    return '—';
  }
  if (seconds < 60) {
    return `${seconds.toFixed(2)}s`;
  }
  const mins = Math.floor(seconds / 60);
  const rem = seconds - mins * 60;
  return `${mins}m ${rem.toFixed(1)}s`;
}

export function extractBackendDetail(payload: unknown): string | null {
  if (!payload) {
    return null;
  }
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (!trimmed) {
      return null;
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return extractBackendDetail(parsed) ?? trimmed;
    } catch {
      return trimmed;
    }
  }
  if (typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    const candidate = record.detail ?? record.error ?? record.message;
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
    if (Array.isArray(candidate) && candidate.length > 0) {
      const first = candidate[0];
      if (typeof first === 'object' && first !== null && 'msg' in first) {
        return String((first as Record<string, unknown>).msg);
      }
      return String(first);
    }
  }
  return null;
}

export function parseApiError(status: number, payload: unknown): string {
  const detail = extractBackendDetail(payload);
  const lowerDetail = (detail ?? '').toLowerCase();

  if (status === 401 || status === 403) {
    return detail
      ? `Unauthorized request (${status}): ${detail}. Verify LONGCAT_API_KEY in frontend/.env.local.`
      : `Unauthorized request (${status}). Verify LONGCAT_API_KEY in frontend/.env.local.`;
  }

  if (status === 429 || lowerDetail.includes('queue is full') || lowerDetail.includes('queue full')) {
    return detail
      ? `GPU queue is full: ${detail}`
      : 'The GPU queue is currently full. Please wait a moment and retry.';
  }

  if (status === 502 || status === 503 || status === 504) {
    if (lowerDetail.includes('queue')) {
      return `GPU queue is full: ${detail}`;
    }
    return detail
      ? `Backend unavailable (${status}): ${detail}`
      : `Backend unavailable (${status}). Check that the LongCat server is running and LONGCAT_API_URL in frontend/.env.local is reachable.`;
  }

  if (detail) {
    return detail;
  }

  return `Request failed with status ${status}.`;
}

export function parseCompletedJobMeta(
  job: JobStatusResponse,
  submittedWithBlankTranscript: boolean,
  fallbackEmotion: EmotionId,
  audioObjectUrl: string
): CompletedJobResult {
  const durationRaw =
    job.duration_seconds ?? job.duration ?? job.audio_duration_seconds ?? null;
  const durationSeconds =
    typeof durationRaw === 'number' && Number.isFinite(durationRaw) ? durationRaw : null;

  const segRaw = job.segment_count ?? job.segments ?? job.num_segments ?? null;
  const segmentCount =
    typeof segRaw === 'number' && Number.isFinite(segRaw) ? segRaw : null;

  const emotionRaw = job.emotion ?? (fallbackEmotion !== 'none' ? fallbackEmotion : null);
  const normalizedEmotion =
    emotionRaw && emotionRaw !== 'none' ? (emotionRaw as ApiEmotion) : null;

  const strength =
    typeof job.strength === 'number' && Number.isFinite(job.strength) ? job.strength : null;

  const route =
    typeof job.route === 'string' && job.route.trim() ? job.route.trim() : null;

  const transcriptRaw =
    job.reference_transcript ?? job.whisper_transcript ?? job.transcribed_reference ?? null;
  const whisperTranscript =
    submittedWithBlankTranscript && typeof transcriptRaw === 'string' && transcriptRaw.trim()
      ? transcriptRaw.trim()
      : null;

  return {
    jobId: job.job_id,
    audioObjectUrl,
    downloadFilename: `longcat-${job.job_id}.wav`,
    durationSeconds,
    emotion: normalizedEmotion,
    strength,
    segmentCount,
    route,
    whisperTranscript,
  };
}
