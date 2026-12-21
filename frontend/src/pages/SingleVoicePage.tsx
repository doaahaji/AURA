import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  createVoiceJob,
  fetchJobAudioBlob,
  fetchJobStatus,
} from '../api/longcatClient';
import { EmotionPanel } from '../components/EmotionPanel';
import { ReferenceVoicePanel } from '../components/ReferenceVoicePanel';
import { ResultPanel } from '../components/ResultPanel';
import { TargetTextPanel } from '../components/TargetTextPanel';
import type {
  CompletedJobResult,
  EmotionId,
  JobStatus,
  ReferenceAudioState,
} from '../types/longcat';
import {
  POLL_INTERVAL_MS,
  buildJobFormData,
  canSubmitJob,
  parseCompletedJobMeta,
} from '../utils/longcat';
import {
  playErrorSound,
  playSuccessSound,
  unlockAudioCue,
} from '../utils/soundCue';

type WorkflowPhase = 'idle' | 'submitting' | 'polling' | 'succeeded' | 'error';

export function SingleVoicePage() {
  const [reference, setReference] = useState<ReferenceAudioState | null>(null);
  const [referenceTranscript, setReferenceTranscript] = useState('');
  const [targetText, setTargetText] = useState('');
  const [emotion, setEmotion] = useState<EmotionId>('none');
  const [strength, setStrength] = useState('');

  const [phase, setPhase] = useState<WorkflowPhase>('idle');
  const [jobStatus, setJobStatus] = useState<JobStatus | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [result, setResult] = useState<CompletedJobResult | null>(null);

  const referenceRef = useRef<ReferenceAudioState | null>(null);
  const resultRef = useRef<CompletedJobResult | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeRunIdRef = useRef(0);

  referenceRef.current = reference;
  resultRef.current = result;

  const stopActivePolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      activeRunIdRef.current += 1;
      stopActivePolling();
      if (referenceRef.current) {
        URL.revokeObjectURL(referenceRef.current.objectUrl);
      }
      if (resultRef.current) {
        URL.revokeObjectURL(resultRef.current.audioObjectUrl);
      }
    };
  }, [stopActivePolling]);

  const handleSelectReference = (next: ReferenceAudioState) => {
    if (referenceRef.current) {
      URL.revokeObjectURL(referenceRef.current.objectUrl);
    }
    setReference(next);
  };

  const handleClearReference = () => {
    if (referenceRef.current) {
      URL.revokeObjectURL(referenceRef.current.objectUrl);
    }
    setReference(null);
  };

  const handleSelectEmotion = (nextEmotion: EmotionId) => {
    if (nextEmotion !== emotion) {
      setEmotion(nextEmotion);
      setStrength('');
    }
  };

  const isBusy = phase === 'submitting' || phase === 'polling';
  const submitEnabled = canSubmitJob({
    hasReference: reference !== null,
    targetText,
    emotion,
    rawStrength: strength,
    isBusy,
  });

  const runGeneration = async () => {
    if (!reference || !submitEnabled) {
      return;
    }

    unlockAudioCue();
    stopActivePolling();
    const runId = ++activeRunIdRef.current;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    if (resultRef.current) {
      URL.revokeObjectURL(resultRef.current.audioObjectUrl);
      setResult(null);
    }

    setPhase('submitting');
    setJobStatus(null);
    setJobId(null);
    setErrorMessage(null);

    const submittedWithBlankTranscript = referenceTranscript.trim().length === 0;
    const submittedEmotion = emotion;

    try {
      const formData = buildJobFormData({
        audio: reference.blob,
        filename: reference.filename,
        targetText,
        referenceTranscript,
        emotion,
        rawStrength: strength,
      });

      const created = await createVoiceJob(formData, controller.signal);
      if (runId !== activeRunIdRef.current) {
        return;
      }

      setJobId(created.job_id);
      setJobStatus(created.status);
      setPhase('polling');

      const pollOnce = async (statusUrl?: string) => {
        if (runId !== activeRunIdRef.current) {
          return;
        }
        try {
          const snapshot = await fetchJobStatus(
            created.job_id,
            statusUrl,
            controller.signal
          );
          if (runId !== activeRunIdRef.current) {
            return;
          }

          setJobStatus(snapshot.status);

          if (snapshot.status === 'queued' || snapshot.status === 'running') {
            pollTimerRef.current = window.setTimeout(() => {
              void pollOnce(snapshot.status_url ?? statusUrl);
            }, POLL_INTERVAL_MS);
            return;
          }

          if (snapshot.status === 'failed') {
            const backendErr =
              snapshot.error ||
              snapshot.detail ||
              snapshot.message ||
              'Audio generation failed on the backend.';
            setErrorMessage(backendErr);
            setPhase('error');
            playErrorSound();
            return;
          }

          if (snapshot.status === 'succeeded') {
            if (!snapshot.audio_url) {
              setErrorMessage(
                'Job completed without an audio_url in the backend response.'
              );
              setPhase('error');
              playErrorSound();
              return;
            }
            const audioBlob = await fetchJobAudioBlob(
              snapshot.audio_url,
              controller.signal
            );
            if (runId !== activeRunIdRef.current) {
              return;
            }
            const audioObjectUrl = URL.createObjectURL(audioBlob);
            const completed = parseCompletedJobMeta(
              snapshot,
              submittedWithBlankTranscript,
              submittedEmotion,
              audioObjectUrl
            );
            setResult(completed);
            setPhase('succeeded');
            playSuccessSound();
          }
        } catch (error) {
          if (
            runId !== activeRunIdRef.current ||
            (error instanceof DOMException && error.name === 'AbortError')
          ) {
            return;
          }
          setErrorMessage(
            error instanceof Error
              ? error.message
              : 'Failed while polling job status.'
          );
          setPhase('error');
          playErrorSound();
        }
      };

      if (created.status === 'succeeded' || created.status === 'failed') {
        await pollOnce(created.status_url);
      } else {
        pollTimerRef.current = window.setTimeout(() => {
          void pollOnce(created.status_url);
        }, POLL_INTERVAL_MS);
      }
    } catch (error) {
      if (
        runId !== activeRunIdRef.current ||
        (error instanceof DOMException && error.name === 'AbortError')
      ) {
        return;
      }
      setErrorMessage(
        error instanceof Error
          ? error.message
          : 'Failed to submit audio generation job.'
      );
      setPhase('error');
      playErrorSound();
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void runGeneration();
  };

  const missingHint =
    !reference && targetText.trim().length === 0
      ? 'Add a reference voice and target text to generate.'
      : !reference
        ? 'Add a reference voice clip to enable generation.'
        : targetText.trim().length === 0
          ? 'Enter target text to enable generation.'
          : null;

  return (
    <form className="wb-grid" onSubmit={handleSubmit} noValidate>
      <div className="wb-col-left">
        <ReferenceVoicePanel
          reference={reference}
          referenceTranscript={referenceTranscript}
          isBusy={isBusy}
          onSelectReference={handleSelectReference}
          onClearReference={handleClearReference}
          onChangeTranscript={setReferenceTranscript}
        />
      </div>

      <div className="wb-col-right">
        <TargetTextPanel
          value={targetText}
          isBusy={isBusy}
          onChange={setTargetText}
        />

        <EmotionPanel
          emotion={emotion}
          strength={strength}
          isBusy={isBusy}
          onSelectEmotion={handleSelectEmotion}
          onChangeStrength={setStrength}
        />

        <div className="wb-generate-bar">
          <button
            type="submit"
            className="wb-btn wb-btn-primary"
            disabled={!submitEnabled}
          >
            {isBusy ? 'Generating…' : 'Generate audio'}
          </button>
          {missingHint && !isBusy && (
            <p className="wb-helper-text">{missingHint}</p>
          )}
        </div>

        <ResultPanel
          phase={phase}
          jobStatus={jobStatus}
          jobId={jobId}
          errorMessage={errorMessage}
          result={result}
          canRetry={submitEnabled}
          onRetry={() => void runGeneration()}
        />
      </div>
    </form>
  );
}
