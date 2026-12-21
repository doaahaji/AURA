import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  createDialogueJob,
  fetchJobAudioBlob,
  fetchJobStatus,
} from '../api/longcatClient';
import { DialogueResultPanel } from '../components/DialogueResultPanel';
import { DialogueScriptPanel } from '../components/DialogueScriptPanel';
import { DialogueSpeakersPanel } from '../components/DialogueSpeakersPanel';
import type {
  DialogueCompletedResult,
  DialogueJobProgress,
  DialogueSpeaker,
  DialogueTurn,
} from '../types/dialogue';
import type { ReferenceAudioState } from '../types/longcat';
import {
  MAX_DIALOGUE_LINES,
  MAX_DIALOGUE_SPEAKERS,
  MIN_DIALOGUE_LINES,
  buildDialogueFormData,
  moveDialogueTurn,
  parseDialogueCompletedResult,
  pickNextTurnSpeakerId,
  removeSpeakerAndReassignTurns,
  validateDialogueReadiness,
} from '../utils/dialogue';
import { POLL_INTERVAL_MS } from '../utils/longcat';
import {
  playErrorSound,
  playSuccessSound,
  unlockAudioCue,
} from '../utils/soundCue';

type DialoguePhase = 'idle' | 'running' | 'succeeded' | 'error';

export function DialoguePage() {
  const idCounterRef = useRef(3);
  const nextId = (prefix: string) => {
    idCounterRef.current += 1;
    return `${prefix}-${idCounterRef.current}`;
  };

  const [speakers, setSpeakers] = useState<DialogueSpeaker[]>([
    { id: 'spk-1', name: 'Speaker 1', reference: null, referenceTranscript: '' },
    { id: 'spk-2', name: 'Speaker 2', reference: null, referenceTranscript: '' },
  ]);
  const [turns, setTurns] = useState<DialogueTurn[]>([
    { id: 'turn-1', speakerId: 'spk-1', targetText: '', emotion: 'none', strength: '' },
    { id: 'turn-2', speakerId: 'spk-2', targetText: '', emotion: 'none', strength: '' },
  ]);

  const [phase, setPhase] = useState<DialoguePhase>('idle');
  const [progress, setProgress] = useState<DialogueJobProgress | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [result, setResult] = useState<DialogueCompletedResult | null>(null);

  const speakersRef = useRef(speakers);
  const resultRef = useRef(result);
  const pollTimerRef = useRef<number | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeRunIdRef = useRef(0);

  speakersRef.current = speakers;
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
      for (const s of speakersRef.current) {
        if (s.reference) {
          URL.revokeObjectURL(s.reference.objectUrl);
        }
      }
      if (resultRef.current) {
        URL.revokeObjectURL(resultRef.current.audioObjectUrl);
      }
    };
  }, [stopActivePolling]);

  const isBusy = phase === 'running';
  const readiness = validateDialogueReadiness(speakers, turns);
  const submitEnabled = !isBusy && readiness.valid;

  const handleAddSpeaker = () => {
    if (speakers.length >= MAX_DIALOGUE_SPEAKERS) {
      return;
    }
    const num = speakers.length + 1;
    setSpeakers((prev) => [
      ...prev,
      {
        id: nextId('spk'),
        name: `Speaker ${num}`,
        reference: null,
        referenceTranscript: '',
      },
    ]);
  };

  const handleRemoveSpeaker = (speakerId: string) => {
    const target = speakers.find((s) => s.id === speakerId);
    const next = removeSpeakerAndReassignTurns(speakers, turns, speakerId);
    if (next.speakers.length !== speakers.length && target?.reference) {
      URL.revokeObjectURL(target.reference.objectUrl);
    }
    setSpeakers(next.speakers);
    setTurns(next.turns);
  };

  const handleUpdateSpeakerName = (speakerId: string, name: string) => {
    setSpeakers((prev) =>
      prev.map((s) => (s.id === speakerId ? { ...s, name } : s))
    );
  };

  const handleSelectSpeakerAudio = (
    speakerId: string,
    reference: ReferenceAudioState
  ) => {
    setSpeakers((prev) =>
      prev.map((s) => {
        if (s.id !== speakerId) {
          return s;
        }
        if (s.reference) {
          URL.revokeObjectURL(s.reference.objectUrl);
        }
        return { ...s, reference };
      })
    );
  };

  const handleClearSpeakerAudio = (speakerId: string) => {
    setSpeakers((prev) =>
      prev.map((s) => {
        if (s.id !== speakerId) {
          return s;
        }
        if (s.reference) {
          URL.revokeObjectURL(s.reference.objectUrl);
        }
        return { ...s, reference: null };
      })
    );
  };

  const handleUpdateSpeakerTranscript = (speakerId: string, transcript: string) => {
    setSpeakers((prev) =>
      prev.map((s) =>
        s.id === speakerId ? { ...s, referenceTranscript: transcript } : s
      )
    );
  };

  const handleAddTurn = () => {
    if (turns.length >= MAX_DIALOGUE_LINES) {
      return;
    }
    const speakerId = pickNextTurnSpeakerId(speakers, turns);
    setTurns((prev) => [
      ...prev,
      {
        id: nextId('turn'),
        speakerId,
        targetText: '',
        emotion: 'none',
        strength: '',
      },
    ]);
  };

  const handleRemoveTurn = (turnId: string) => {
    if (turns.length <= MIN_DIALOGUE_LINES) {
      return;
    }
    setTurns((prev) => prev.filter((t) => t.id !== turnId));
  };

  const handleMoveTurn = (index: number, direction: 'up' | 'down') => {
    setTurns((prev) => moveDialogueTurn(prev, index, direction));
  };

  const handleUpdateTurn = (
    turnId: string,
    patch: Partial<Pick<DialogueTurn, 'speakerId' | 'targetText' | 'emotion' | 'strength'>>
  ) => {
    setTurns((prev) =>
      prev.map((t) => (t.id === turnId ? { ...t, ...patch } : t))
    );
  };

  const runDialogueGeneration = async () => {
    if (!submitEnabled) {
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

    setPhase('running');
    setProgress({
      jobId: null,
      jobStatus: null,
      phase: 'submitting',
    });
    setErrorMessage(null);

    try {
      const formData = buildDialogueFormData(speakers, turns);
      const created = await createDialogueJob(formData, controller.signal);
      if (runId !== activeRunIdRef.current) {
        return;
      }

      setProgress({
        jobId: created.job_id,
        jobStatus: created.status,
        phase: 'polling',
      });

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

          setProgress({
            jobId: created.job_id,
            jobStatus: snapshot.status,
            phase: 'polling',
          });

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
              'Dialogue generation failed on the backend.';
            setErrorMessage(backendErr);
            setPhase('error');
            setProgress(null);
            playErrorSound();
            return;
          }

          if (snapshot.status === 'succeeded') {
            if (!snapshot.audio_url) {
              setErrorMessage(
                'Dialogue job completed without an audio_url in the backend response.'
              );
              setPhase('error');
              setProgress(null);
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
            const completed = parseDialogueCompletedResult(
              snapshot,
              speakersRef.current,
              audioObjectUrl
            );
            setResult(completed);
            setPhase('succeeded');
            setProgress(null);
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
              : 'Failed while polling dialogue job status.'
          );
          setPhase('error');
          setProgress(null);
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
          : 'Failed to submit dialogue generation job.'
      );
      setPhase('error');
      setProgress(null);
      playErrorSound();
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void runDialogueGeneration();
  };

  return (
    <form className="wb-grid" onSubmit={handleSubmit} noValidate>
      <div className="wb-col-left">
        <DialogueSpeakersPanel
          speakers={speakers}
          isBusy={isBusy}
          onAddSpeaker={handleAddSpeaker}
          onRemoveSpeaker={handleRemoveSpeaker}
          onUpdateSpeakerName={handleUpdateSpeakerName}
          onSelectSpeakerAudio={handleSelectSpeakerAudio}
          onClearSpeakerAudio={handleClearSpeakerAudio}
          onUpdateSpeakerTranscript={handleUpdateSpeakerTranscript}
        />
      </div>

      <div className="wb-col-right">
        <DialogueScriptPanel
          speakers={speakers}
          turns={turns}
          isBusy={isBusy}
          onAddTurn={handleAddTurn}
          onRemoveTurn={handleRemoveTurn}
          onMoveTurn={handleMoveTurn}
          onUpdateTurn={handleUpdateTurn}
        />

        <div className="wb-generate-bar">
          <button
            type="submit"
            className="wb-btn wb-btn-primary"
            disabled={!submitEnabled}
          >
            {isBusy ? 'Generating…' : 'Generate dialogue audio'}
          </button>
          {!readiness.valid && readiness.reason && !isBusy && (
            <p className="wb-helper-text">{readiness.reason}</p>
          )}
        </div>

        <DialogueResultPanel
          phase={phase}
          progress={progress}
          errorMessage={errorMessage}
          result={result}
          canRetry={submitEnabled}
          onRetry={() => void runDialogueGeneration()}
        />
      </div>
    </form>
  );
}
