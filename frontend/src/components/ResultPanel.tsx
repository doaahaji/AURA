import { AlertCircle, Download } from 'lucide-react';
import type { CompletedJobResult, JobStatus } from '../types/longcat';
import { formatDuration, getEmotionLabel } from '../utils/longcat';

interface ResultPanelProps {
  phase: 'idle' | 'submitting' | 'polling' | 'succeeded' | 'error';
  jobStatus: JobStatus | null;
  jobId: string | null;
  errorMessage: string | null;
  result: CompletedJobResult | null;
  canRetry: boolean;
  onRetry: () => void;
}

export function ResultPanel({
  phase,
  jobStatus,
  jobId,
  errorMessage,
  result,
  canRetry,
  onRetry,
}: ResultPanelProps) {
  const isLoading = phase === 'submitting' || phase === 'polling';
  const loadingLabel =
    phase === 'submitting'
      ? 'Submitting job…'
      : jobStatus === 'running'
        ? 'Generating audio…'
        : 'Queued';

  return (
    <section className="wb-card wb-result-panel" aria-labelledby="result-heading">
      <div className="wb-card-header wb-card-header-row">
        <h2 id="result-heading" className="wb-heading">
          Result
        </h2>
        {jobId && isLoading && (
          <span className="wb-mono-meta">Job {jobId}</span>
        )}
      </div>

      {phase === 'idle' && (
        <p className="wb-empty-result">
          Add a reference voice clip and enter what the voice should say, then
          select Generate audio.
        </p>
      )}

      {isLoading && (
        <div
          className="wb-loading-state"
          role="status"
          aria-live="polite"
          data-testid="job-loading"
        >
          <span className="wb-spinner" aria-hidden="true" />
          <div className="wb-loading-copy">
            <span className="wb-loading-title">{loadingLabel}</span>
            <span className="wb-helper-text">
              {jobStatus === 'running'
                ? 'Synthesizing speech on the GPU worker.'
                : 'Waiting for an available GPU slot.'}
            </span>
          </div>
        </div>
      )}

      {phase === 'error' && errorMessage && (
        <div className="wb-error-state" role="alert" data-testid="job-error">
          <div className="wb-error-row">
            <AlertCircle size={18} className="wb-error-icon" aria-hidden="true" />
            <p className="wb-error-text">{errorMessage}</p>
          </div>
          {canRetry && (
            <button
              type="button"
              className="wb-btn wb-btn-secondary"
              onClick={onRetry}
            >
              Retry
            </button>
          )}
        </div>
      )}

      {phase === 'succeeded' && result && (
        <div className="wb-result-ready" data-testid="job-succeeded">
          <audio
            controls
            src={result.audioObjectUrl}
            className="wb-audio-player"
            aria-label="Generated speech audio"
          />

          <div className="wb-result-actions">
            <a
              href={result.audioObjectUrl}
              download={result.downloadFilename}
              className="wb-btn wb-btn-secondary"
            >
              <Download size={15} aria-hidden="true" />
              <span>Download WAV</span>
            </a>
          </div>

          <dl className="wb-meta-grid">
            <div className="wb-meta-item">
              <dt>Duration</dt>
              <dd className="wb-mono-value">
                {formatDuration(result.durationSeconds)}
              </dd>
            </div>
            <div className="wb-meta-item">
              <dt>Route</dt>
              <dd className="wb-mono-value">{result.route ?? '—'}</dd>
            </div>
            <div className="wb-meta-item">
              <dt>Segments</dt>
              <dd className="wb-mono-value">
                {result.segmentCount !== null ? String(result.segmentCount) : '—'}
              </dd>
            </div>
            {result.emotion && (
              <div className="wb-meta-item">
                <dt>Emotion</dt>
                <dd>{getEmotionLabel(result.emotion)}</dd>
              </div>
            )}
          </dl>

          {result.whisperTranscript && (
            <div className="wb-whisper-box" data-testid="whisper-transcript">
              <p className="wb-label">Whisper reference transcript</p>
              <p className="wb-whisper-text">{result.whisperTranscript}</p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
