import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import { Mic, RotateCcw, Square, Upload } from 'lucide-react';
import type { ReferenceAudioState } from '../types/longcat';
import {
  formatBytes,
  formatTimer,
  pickSupportedRecordingMimeType,
  recordingExtensionFromMimeType,
  validateAudioFile,
  validateRecordedBlob,
} from '../utils/longcat';
import { playErrorSound, unlockAudioCue } from '../utils/soundCue';

interface ReferenceVoicePanelProps {
  reference: ReferenceAudioState | null;
  referenceTranscript: string;
  isBusy: boolean;
  onSelectReference: (next: ReferenceAudioState) => void;
  onClearReference: () => void;
  onChangeTranscript: (value: string) => void;
}

function describeMicrophoneError(error: unknown): string {
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    return 'Microphone recording requires a secure context (localhost or HTTPS). You can still upload a WAV or MP3 file.';
  }
  if (error instanceof DOMException) {
    switch (error.name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
        return 'Microphone permission was denied. Allow microphone access in your browser site settings and try again, or upload a WAV/MP3 file.';
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return 'No microphone was detected on this device. Connect a microphone or upload a WAV/MP3 file.';
      case 'NotReadableError':
      case 'TrackStartError':
        return 'Your microphone is currently in use by another application. Close other audio apps and try again.';
      case 'NotSupportedError':
        return 'This browser does not support in-browser audio recording. Please upload a WAV or MP3 file.';
      default:
        return `Could not start microphone recording (${error.message || error.name}).`;
    }
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return 'Could not access the microphone. Please check permissions or upload a WAV/MP3 file.';
}

export function ReferenceVoicePanel({
  reference,
  referenceTranscript,
  isBusy,
  onSelectReference,
  onClearReference,
  onChangeTranscript,
}: ReferenceVoicePanelProps) {
  const fileInputId = useId();
  const transcriptId = useId();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const timerIntervalRef = useRef<number | null>(null);

  const [isRecording, setIsRecording] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [isDragActive, setIsDragActive] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const releaseMicrophone = () => {
    if (timerIntervalRef.current !== null) {
      window.clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
    mediaRecorderRef.current = null;
  };

  useEffect(() => {
    return () => {
      if (
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state !== 'inactive'
      ) {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore recorder teardown error on unmount
        }
      }
      releaseMicrophone();
    };
  }, []);

  const handleFile = (file: File) => {
    unlockAudioCue();
    const validationError = validateAudioFile(file);
    if (validationError) {
      setErrorMessage(validationError);
      playErrorSound();
      return;
    }
    setErrorMessage(null);
    const objectUrl = URL.createObjectURL(file);
    onSelectReference({
      blob: file,
      filename: file.name,
      objectUrl,
      sizeBytes: file.size,
      mimeType: file.type || 'audio/wav',
      source: 'upload',
    });
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) {
      handleFile(file);
    }
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (!isBusy && !isRecording) {
      setIsDragActive(true);
    }
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragActive(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragActive(false);
    if (isBusy || isRecording) {
      return;
    }
    const file = event.dataTransfer.files?.[0];
    if (file) {
      handleFile(file);
    }
  };

  const startRecording = async () => {
    if (isBusy || isRecording) {
      return;
    }
    unlockAudioCue();
    setErrorMessage(null);

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function' ||
      typeof MediaRecorder === 'undefined'
    ) {
      setErrorMessage(
        'In-browser microphone recording is not supported here. Please upload a WAV or MP3 file.'
      );
      playErrorSound();
      return;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      setErrorMessage(describeMicrophoneError(error));
      playErrorSound();
      return;
    }

    mediaStreamRef.current = stream;
    recordedChunksRef.current = [];

    try {
      const mimeType = pickSupportedRecordingMimeType((candidate) =>
        MediaRecorder.isTypeSupported(candidate)
      );
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          recordedChunksRef.current.push(event.data);
        }
      };

      recorder.onerror = () => {
        releaseMicrophone();
        setIsRecording(false);
        setElapsedSeconds(0);
        setErrorMessage(
          'An error occurred while recording audio. Please try again or upload a WAV/MP3 file.'
        );
        playErrorSound();
      };

      recorder.onstop = () => {
        const effectiveMime =
          recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(recordedChunksRef.current, {
          type: effectiveMime,
        });
        recordedChunksRef.current = [];
        releaseMicrophone();
        setIsRecording(false);
        setElapsedSeconds(0);

        const validationError = validateRecordedBlob(blob);
        if (validationError) {
          setErrorMessage(validationError);
          playErrorSound();
          return;
        }

        const ext = recordingExtensionFromMimeType(effectiveMime);
        const objectUrl = URL.createObjectURL(blob);
        onSelectReference({
          blob,
          filename: `mic-reference.${ext}`,
          objectUrl,
          sizeBytes: blob.size,
          mimeType: effectiveMime,
          source: 'recording',
        });
      };

      recorder.start(250);
      setIsRecording(true);
      setElapsedSeconds(0);
      timerIntervalRef.current = window.setInterval(() => {
        setElapsedSeconds((prev) => prev + 1);
      }, 1000);
    } catch (error) {
      releaseMicrophone();
      setIsRecording(false);
      setElapsedSeconds(0);
      setErrorMessage(describeMicrophoneError(error));
      playErrorSound();
    }
  };

  const stopRecording = () => {
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    } else {
      releaseMicrophone();
      setIsRecording(false);
      setElapsedSeconds(0);
    }
  };

  const handleReplace = () => {
    if (isBusy) {
      return;
    }
    setErrorMessage(null);
    onClearReference();
  };

  return (
    <section className="wb-card wb-reference-panel" aria-labelledby="ref-voice-heading">
      <div className="wb-card-header">
        <h2 id="ref-voice-heading" className="wb-heading">
          Reference Voice
        </h2>
        <p className="wb-subtle-copy">
          Uses up to the first 12 seconds of your reference clip (20 MiB max).
        </p>
      </div>

      {reference ? (
        <div className="wb-reference-loaded" data-testid="reference-loaded">
          <div className="wb-reference-meta">
            <span className="wb-reference-filename" title={reference.filename}>
              {reference.filename}
            </span>
            <span className="wb-mono-meta">
              {reference.source === 'recording' ? 'Recorded' : 'Uploaded'} ·{' '}
              {formatBytes(reference.sizeBytes)}
            </span>
          </div>

          <audio
            controls
            src={reference.objectUrl}
            className="wb-audio-player"
            aria-label="Reference voice preview"
          />

          <div className="wb-reference-actions">
            <button
              type="button"
              className="wb-btn wb-btn-secondary"
              onClick={handleReplace}
              disabled={isBusy}
            >
              <RotateCcw size={15} aria-hidden="true" />
              <span>Replace</span>
            </button>
          </div>
        </div>
      ) : isRecording ? (
        <div className="wb-recording-box" role="status" aria-live="polite">
          <div className="wb-recording-status-row">
            <span className="wb-recording-label">Recording microphone…</span>
            <span className="wb-recording-timer" data-testid="recording-timer">
              {formatTimer(elapsedSeconds)}
            </span>
          </div>
          <p className="wb-helper-text">
            Speak clearly for up to 12 seconds, then click Stop.
          </p>
          <button
            type="button"
            className="wb-btn wb-btn-stop"
            onClick={stopRecording}
          >
            <Square size={14} aria-hidden="true" />
            <span>Stop</span>
          </button>
        </div>
      ) : (
        <div className="wb-reference-input-group">
          <div
            className={`wb-dropzone${isDragActive ? ' is-drag-active' : ''}`}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            data-testid="reference-dropzone"
          >
            <input
              ref={fileInputRef}
              id={fileInputId}
              type="file"
              accept=".wav,.mp3,audio/wav,audio/x-wav,audio/mpeg,audio/mp3"
              className="wb-sr-only"
              onChange={handleFileInputChange}
              disabled={isBusy}
            />
            <Upload size={20} className="wb-dropzone-icon" aria-hidden="true" />
            <p className="wb-dropzone-title">Drag and drop WAV or MP3</p>
            <p className="wb-dropzone-hint">Up to 20 MiB</p>
            <button
              type="button"
              className="wb-btn wb-btn-secondary"
              onClick={() => fileInputRef.current?.click()}
              disabled={isBusy}
            >
              Choose audio file
            </button>
          </div>

          <div className="wb-or-divider" aria-hidden="true">
            <span>or</span>
          </div>

          <button
            type="button"
            className="wb-btn wb-btn-secondary wb-btn-full"
            onClick={startRecording}
            disabled={isBusy}
          >
            <Mic size={16} aria-hidden="true" />
            <span>Record from microphone</span>
          </button>
        </div>
      )}

      {errorMessage && (
        <div className="wb-inline-error" role="alert">
          {errorMessage}
        </div>
      )}

      <div className="wb-field wb-transcript-field">
        <div className="wb-label-row">
          <label htmlFor={transcriptId} className="wb-label">
            Reference transcript
          </label>
          <span className="wb-label-optional">Optional</span>
        </div>
        <textarea
          id={transcriptId}
          className="wb-textarea"
          rows={3}
          value={referenceTranscript}
          onChange={(e) => onChangeTranscript(e.target.value)}
          placeholder="Transcript of the first 12 seconds of your reference clip..."
          disabled={isBusy}
        />
        <p className="wb-helper-text">
          Leave blank to transcribe automatically with Whisper. The backend uses
          up to the first 12 seconds of the reference; a manual transcript
          should match that excerpt.
        </p>
      </div>
    </section>
  );
}
