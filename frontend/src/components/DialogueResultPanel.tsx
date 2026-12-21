import { AlertCircle, AlertTriangle, Download } from 'lucide-react';
import type {
  DialogueCompletedResult,
  DialogueJobProgress,
} from '../types/dialogue';
import { formatDuration, getEmotionLabel } from '../utils/longcat';

interface DialogueResultPanelProps {
  phase: 'idle' | 'running' | 'succeeded' | 'error';
  progress: DialogueJobProgress | null;
  errorMessage: string | null;
  result: DialogueCompletedResult | null;
  canRetry: boolean;
  onRetry: () => void;
}

export function DialogueResultPanel({
  phase,
  progress,
  errorMessage,
  result,
  canRetry,
  onRetry,
}: DialogueResultPanelProps) {
  const statusLabel = progress
    ? progress.phase === 'submitting'
      ? 'Submitting dialogue job…'
      : progress.jobStatus === 'running'
        ? 'Generating dialogue…'
        : 'Queued'
    : '';

  const statusHelper =
    progress?.phase === 'polling' && progress.jobStatus === 'running'
      ? 'Synthesizing and assembling the dialogue on the GPU worker.'
      : 'Waiting for an available GPU slot.';

  return (
    <section
      className="wb-card wb-result-panel"
      aria-labelledby="dialogue-result-heading"
    >
      <div className="wb-card-header wb-card-header-row">
        <h2 id="dialogue-result-heading" className="wb-heading">
          Result
        </h2>
        {phase === 'running' && progress?.jobId && (
          <span className="wb-mono-meta">Job {progress.jobId}</span>
        )}
      </div>

      {phase === 'idle' && (
        <p className="wb-empty-result">
          Assign reference voices to at least two speakers, write 2–100 ordered
          dialogue lines, and select Generate dialogue audio.
        </p>
      )}

      {phase === 'running' && progress && (
        <div
          className="wb-loading-state"
          role="status"
          aria-live="polite"
          data-testid="dialogue-loading"
        >
          <span className="wb-spinner" aria-hidden="true" />
          <div className="wb-loading-copy">
            <span className="wb-loading-title">{statusLabel}</span>
            <span className="wb-helper-text">{statusHelper}</span>
          </div>
        </div>
      )}

      {phase === 'error' && errorMessage && (
        <div className="wb-error-state" role="alert" data-testid="dialogue-error">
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
        <div className="wb-result-ready" data-testid="dialogue-succeeded">
          {result.needsReview && (
            <div
              className="wb-review-notice"
              role="status"
              data-testid="dialogue-needs-review"
            >
              <AlertTriangle size={16} aria-hidden="true" />
              <span>Some segments may need review</span>
            </div>
          )}

          <audio
            controls
            src={result.audioObjectUrl}
            className="wb-audio-player"
            aria-label="Generated dialogue audio"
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

          {(result.durationSeconds !== null ||
            result.segmentCount !== null ||
            result.route !== null) && (
            <dl className="wb-meta-grid">
              {result.durationSeconds !== null && (
                <div className="wb-meta-item">
                  <dt>Duration</dt>
                  <dd className="wb-mono-value">
                    {formatDuration(result.durationSeconds)}
                  </dd>
                </div>
              )}
              {result.route !== null && (
                <div className="wb-meta-item">
                  <dt>Route</dt>
                  <dd className="wb-mono-value">{result.route}</dd>
                </div>
              )}
              {result.segmentCount !== null && (
                <div className="wb-meta-item">
                  <dt>Segments</dt>
                  <dd className="wb-mono-value">{result.segmentCount}</dd>
                </div>
              )}
            </dl>
          )}

          {result.segments.length > 0 && (
            <div className="wb-turn-breakdown" data-testid="dialogue-turn-breakdown">
              <p className="wb-label">Segment details</p>
              <ol className="wb-breakdown-list">
                {result.segments.map((seg, idx) => (
                  <li key={`${seg.index}-${idx}`} className="wb-breakdown-row">
                    <div className="wb-breakdown-main">
                      <span className="wb-mono-meta">
                        {String(seg.index + 1).padStart(2, '0')}
                      </span>
                      {seg.speakerName && (
                        <span className="wb-breakdown-speaker">
                          {seg.speakerName}
                        </span>
                      )}
                      <span className="wb-mono-meta">
                        {[
                          seg.durationSeconds !== null
                            ? formatDuration(seg.durationSeconds)
                            : null,
                          seg.route,
                          seg.emotion ? getEmotionLabel(seg.emotion) : null,
                          seg.needsReview ? 'needs review' : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </div>
                    {seg.whisperTranscript && (
                      <p className="wb-helper-text">
                        Whisper transcript: {seg.whisperTranscript}
                      </p>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
