import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import { Mic, Plus, RotateCcw, Square, Trash2, Upload } from 'lucide-react';
import type { DialogueSpeaker } from '../types/dialogue';
import type { ReferenceAudioState } from '../types/longcat';
import {
  MAX_DIALOGUE_SPEAKERS,
  MIN_DIALOGUE_SPEAKERS,
} from '../utils/dialogue';
import {
  formatBytes,
  formatTimer,
  pickSupportedRecordingMimeType,
  recordingExtensionFromMimeType,
  validateAudioFile,
  validateRecordedBlob,
} from '../utils/longcat';
import { playErrorSound, unlockAudioCue } from '../utils/soundCue';

interface DialogueSpeakersPanelProps {
  speakers: readonly DialogueSpeaker[];
  isBusy: boolean;
  onAddSpeaker: () => void;
  onRemoveSpeaker: (speakerId: string) => void;
  onUpdateSpeakerName: (speakerId: string, name: string) => void;
  onSelectSpeakerAudio: (speakerId: string, reference: ReferenceAudioState) => void;
  onClearSpeakerAudio: (speakerId: string) => void;
  onUpdateSpeakerTranscript: (speakerId: string, transcript: string) => void;
}

function describeMicError(error: unknown): string {
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    return 'Microphone recording requires localhost or HTTPS. You can still upload a WAV or MP3 file.';
  }
  if (error instanceof DOMException) {
    switch (error.name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
        return 'Microphone permission was denied. Allow access in site settings or upload a WAV/MP3 file.';
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return 'No microphone was detected. Connect a microphone or upload a WAV/MP3 file.';
      case 'NotReadableError':
      case 'TrackStartError':
        return 'Microphone is busy in another app. Close other audio apps or upload a WAV/MP3 file.';
      case 'NotSupportedError':
        return 'In-browser recording is not supported here. Upload a WAV or MP3 file.';
      default:
        return `Could not start microphone recording (${error.message || error.name}).`;
    }
  }
  return 'Could not access the microphone. Check permissions or upload a WAV/MP3 file.';
}

export function DialogueSpeakersPanel({
  speakers,
  isBusy,
  onAddSpeaker,
  onRemoveSpeaker,
  onUpdateSpeakerName,
  onSelectSpeakerAudio,
  onClearSpeakerAudio,
  onUpdateSpeakerTranscript,
}: DialogueSpeakersPanelProps) {
  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const timerIntervalRef = useRef<number | null>(null);

  const [recordingSpeakerId, setRecordingSpeakerId] = useState<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [dragSpeakerId, setDragSpeakerId] = useState<string | null>(null);
  const [errorsBySpeaker, setErrorsBySpeaker] = useState<Record<string, string>>({});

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

  const setSpeakerError = (speakerId: string, message: string | null) => {
    if (message) {
      playErrorSound();
    }
    setErrorsBySpeaker((prev) => {
      const next = { ...prev };
      if (message) {
        next[speakerId] = message;
      } else {
        delete next[speakerId];
      }
      return next;
    });
  };

  const handleFile = (speakerId: string, file: File) => {
    unlockAudioCue();
    const validationError = validateAudioFile(file);
    if (validationError) {
      setSpeakerError(speakerId, validationError);
      return;
    }
    setSpeakerError(speakerId, null);
    const objectUrl = URL.createObjectURL(file);
    onSelectSpeakerAudio(speakerId, {
      blob: file,
      filename: file.name,
      objectUrl,
      sizeBytes: file.size,
      mimeType: file.type || 'audio/wav',
      source: 'upload',
    });
  };

  const handleFileChange = (
    speakerId: string,
    event: ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) {
      handleFile(speakerId, file);
    }
  };

  const handleDragOver = (speakerId: string, event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (!isBusy && recordingSpeakerId === null) {
      setDragSpeakerId(speakerId);
    }
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragSpeakerId(null);
  };

  const handleDrop = (speakerId: string, event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragSpeakerId(null);
    if (isBusy || recordingSpeakerId !== null) {
      return;
    }
    const file = event.dataTransfer.files?.[0];
    if (file) {
      handleFile(speakerId, file);
    }
  };

  const startRecordingForSpeaker = async (speakerId: string) => {
    if (isBusy || recordingSpeakerId !== null) {
      return;
    }
    unlockAudioCue();
    setSpeakerError(speakerId, null);

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function' ||
      typeof MediaRecorder === 'undefined'
    ) {
      setSpeakerError(
        speakerId,
        'In-browser microphone recording is not supported here. Please upload a WAV or MP3 file.'
      );
      return;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      setSpeakerError(speakerId, describeMicError(error));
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
        setRecordingSpeakerId(null);
        setElapsedSeconds(0);
        setSpeakerError(
          speakerId,
          'An error occurred while recording audio. Please try again or upload a WAV/MP3 file.'
        );
      };

      recorder.onstop = () => {
        const effectiveMime = recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(recordedChunksRef.current, { type: effectiveMime });
        recordedChunksRef.current = [];
        releaseMicrophone();
        setRecordingSpeakerId(null);
        setElapsedSeconds(0);

        const validationError = validateRecordedBlob(blob);
        if (validationError) {
          setSpeakerError(speakerId, validationError);
          return;
        }

        const ext = recordingExtensionFromMimeType(effectiveMime);
        const objectUrl = URL.createObjectURL(blob);
        onSelectSpeakerAudio(speakerId, {
          blob,
          filename: `speaker-reference.${ext}`,
          objectUrl,
          sizeBytes: blob.size,
          mimeType: effectiveMime,
          source: 'recording',
        });
      };

      recorder.start(250);
      setRecordingSpeakerId(speakerId);
      setElapsedSeconds(0);
      timerIntervalRef.current = window.setInterval(() => {
        setElapsedSeconds((prev) => prev + 1);
      }, 1000);
    } catch (error) {
      releaseMicrophone();
      setRecordingSpeakerId(null);
      setElapsedSeconds(0);
      setSpeakerError(speakerId, describeMicError(error));
    }
  };

  const stopRecording = () => {
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    } else {
      releaseMicrophone();
      setRecordingSpeakerId(null);
      setElapsedSeconds(0);
    }
  };

  return (
    <section
      className="wb-card wb-reference-panel"
      aria-labelledby="speakers-heading"
    >
      <div className="wb-card-header wb-card-header-row">
        <div>
          <h2 id="speakers-heading" className="wb-heading">
            Reference Voices
          </h2>
          <p className="wb-subtle-copy">
            2–10 speakers (first 12s used per clip, 20 MiB max).
          </p>
        </div>
        <button
          type="button"
          className="wb-btn wb-btn-secondary wb-btn-sm"
          onClick={onAddSpeaker}
          disabled={isBusy || speakers.length >= MAX_DIALOGUE_SPEAKERS}
        >
          <Plus size={15} aria-hidden="true" />
          <span>Add speaker</span>
        </button>
      </div>

      <div className="wb-speaker-list">
        {speakers.map((speaker, idx) => {
          const isThisRecording = recordingSpeakerId === speaker.id;
          const isOtherRecording =
            recordingSpeakerId !== null && recordingSpeakerId !== speaker.id;
          const errorMsg = errorsBySpeaker[speaker.id];
          const speakerNumber = String(idx + 1).padStart(2, '0');
          const displayName = speaker.name.trim() || `Speaker ${idx + 1}`;

          return (
            <div
              key={speaker.id}
              className="wb-speaker-item"
              data-testid={`speaker-item-${idx + 1}`}
            >
              <div className="wb-speaker-top-row">
                <span className="wb-index-tag" aria-hidden="true">
                  {speakerNumber}
                </span>
                <input
                  type="text"
                  className="wb-input wb-speaker-name-input"
                  value={speaker.name}
                  onChange={(e) => onUpdateSpeakerName(speaker.id, e.target.value)}
                  placeholder={`Speaker ${idx + 1}`}
                  aria-label={`Speaker ${idx + 1} name`}
                  disabled={isBusy}
                />
                {speakers.length > MIN_DIALOGUE_SPEAKERS && (
                  <button
                    type="button"
                    className="wb-icon-btn"
                    onClick={() => {
                      setSpeakerError(speaker.id, null);
                      onRemoveSpeaker(speaker.id);
                    }}
                    disabled={isBusy || isThisRecording}
                    aria-label={`Remove ${displayName}`}
                    title={`Remove ${displayName}`}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                )}
              </div>

              {speaker.reference ? (
                <div className="wb-reference-loaded">
                  <div className="wb-reference-meta">
                    <span
                      className="wb-reference-filename"
                      title={speaker.reference.filename}
                    >
                      {speaker.reference.filename}
                    </span>
                    <span className="wb-mono-meta">
                      {speaker.reference.source === 'recording'
                        ? 'Recorded'
                        : 'Uploaded'}{' '}
                      · {formatBytes(speaker.reference.sizeBytes)}
                    </span>
                  </div>
                  <audio
                    controls
                    src={speaker.reference.objectUrl}
                    className="wb-audio-player"
                    aria-label={`${displayName} reference audio`}
                  />
                  <div className="wb-reference-actions">
                    <button
                      type="button"
                      className="wb-btn wb-btn-secondary wb-btn-sm"
                      onClick={() => {
                        setSpeakerError(speaker.id, null);
                        onClearSpeakerAudio(speaker.id);
                      }}
                      disabled={isBusy}
                    >
                      <RotateCcw size={14} aria-hidden="true" />
                      <span>Replace</span>
                    </button>
                  </div>
                </div>
              ) : isThisRecording ? (
                <div className="wb-recording-box" role="status" aria-live="polite">
                  <div className="wb-recording-status-row">
                    <span className="wb-recording-label">
                      Recording {displayName}…
                    </span>
                    <span className="wb-recording-timer">
                      {formatTimer(elapsedSeconds)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="wb-btn wb-btn-stop wb-btn-sm"
                    onClick={stopRecording}
                  >
                    <Square size={14} aria-hidden="true" />
                    <span>Stop</span>
                  </button>
                </div>
              ) : (
                <div
                  className={`wb-dropzone wb-dropzone-compact${
                    dragSpeakerId === speaker.id ? ' is-drag-active' : ''
                  }`}
                  onDragOver={(e) => handleDragOver(speaker.id, e)}
                  onDragLeave={handleDragLeave}
                  onDrop={(e) => handleDrop(speaker.id, e)}
                >
                  <input
                    ref={(el) => {
                      fileInputRefs.current[speaker.id] = el;
                    }}
                    type="file"
                    accept=".wav,.mp3,audio/wav,audio/x-wav,audio/mpeg,audio/mp3"
                    className="wb-sr-only"
                    onChange={(e) => handleFileChange(speaker.id, e)}
                    disabled={isBusy}
                    aria-label={`Upload WAV or MP3 for ${displayName}`}
                  />
                  <p className="wb-dropzone-hint-compact">
                    Drop WAV / MP3 or record
                  </p>
                  <div className="wb-compact-audio-btns">
                    <button
                      type="button"
                      className="wb-btn wb-btn-secondary wb-btn-sm"
                      onClick={() => fileInputRefs.current[speaker.id]?.click()}
                      disabled={isBusy || isOtherRecording}
                    >
                      <Upload size={14} aria-hidden="true" />
                      <span>Choose file</span>
                    </button>
                    <button
                      type="button"
                      className="wb-btn wb-btn-secondary wb-btn-sm"
                      onClick={() => startRecordingForSpeaker(speaker.id)}
                      disabled={isBusy || isOtherRecording}
                    >
                      <Mic size={14} aria-hidden="true" />
                      <span>Record</span>
                    </button>
                  </div>
                </div>
              )}

              {errorMsg && (
                <div className="wb-inline-error" role="alert">
                  {errorMsg}
                </div>
              )}

              <div className="wb-field">
                <div className="wb-label-row">
                  <label
                    htmlFor={`speaker-transcript-${speaker.id}`}
                    className="wb-label"
                  >
                    Reference transcript
                  </label>
                  <span className="wb-label-optional">Optional</span>
                </div>
                <textarea
                  id={`speaker-transcript-${speaker.id}`}
                  className="wb-textarea"
                  rows={2}
                  value={speaker.referenceTranscript}
                  onChange={(e) =>
                    onUpdateSpeakerTranscript(speaker.id, e.target.value)
                  }
                  placeholder="Optional transcript for first 12s..."
                  disabled={isBusy}
                />
                <p className="wb-helper-text">
                  Leave blank to transcribe automatically with Whisper.
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
