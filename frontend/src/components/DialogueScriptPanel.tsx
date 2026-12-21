import { ArrowDown, ArrowUp, Check, Plus, Trash2 } from 'lucide-react';
import type { DialogueSpeaker, DialogueTurn } from '../types/dialogue';
import type { EmotionId } from '../types/longcat';
import {
  MAX_DIALOGUE_LINES,
  MIN_DIALOGUE_LINES,
} from '../utils/dialogue';
import {
  EMOTION_OPTIONS,
  MAX_TARGET_TEXT_LENGTH,
  getEmotionDefaultPlaceholder,
  validateStrength,
} from '../utils/longcat';

interface DialogueScriptPanelProps {
  speakers: readonly DialogueSpeaker[];
  turns: readonly DialogueTurn[];
  isBusy: boolean;
  onAddTurn: () => void;
  onRemoveTurn: (turnId: string) => void;
  onMoveTurn: (index: number, direction: 'up' | 'down') => void;
  onUpdateTurn: (
    turnId: string,
    patch: Partial<Pick<DialogueTurn, 'speakerId' | 'targetText' | 'emotion' | 'strength'>>
  ) => void;
}

export function DialogueScriptPanel({
  speakers,
  turns,
  isBusy,
  onAddTurn,
  onRemoveTurn,
  onMoveTurn,
  onUpdateTurn,
}: DialogueScriptPanelProps) {
  return (
    <section className="wb-card" aria-labelledby="dialogue-script-heading">
      <div className="wb-card-header wb-card-header-row">
        <div>
          <h2 id="dialogue-script-heading" className="wb-heading">
            Dialogue Script
          </h2>
          <p className="wb-subtle-copy">
            Lines are sent in top-to-bottom order (2–100 lines); the backend
            assembles the dialogue WAV.
          </p>
        </div>
        <span className="wb-mono-meta">
          {turns.length} / {MAX_DIALOGUE_LINES} lines
        </span>
      </div>

      <div className="wb-turn-list">
        {turns.map((turn, index) => {
          const lineNumber = index + 1;
          const lineTag = String(lineNumber).padStart(2, '0');
          const strengthCheck = validateStrength(turn.emotion, turn.strength);
          const placeholder = getEmotionDefaultPlaceholder(turn.emotion);

          const handleSelectEmotion = (nextEmotion: EmotionId) => {
            if (nextEmotion !== turn.emotion) {
              onUpdateTurn(turn.id, { emotion: nextEmotion, strength: '' });
            }
          };

          return (
            <div
              key={turn.id}
              className="wb-turn-item"
              data-testid={`dialogue-turn-${lineNumber}`}
            >
              <div className="wb-turn-header">
                <div className="wb-turn-speaker-wrap">
                  <span className="wb-index-tag" aria-hidden="true">
                    {lineTag}
                  </span>
                  <select
                    className="wb-select"
                    value={turn.speakerId}
                    onChange={(e) =>
                      onUpdateTurn(turn.id, { speakerId: e.target.value })
                    }
                    aria-label={`Speaker for line ${lineNumber}`}
                    disabled={isBusy}
                  >
                    {speakers.map((speaker, sIdx) => {
                      const label = speaker.name.trim() || `Speaker ${sIdx + 1}`;
                      return (
                        <option key={speaker.id} value={speaker.id}>
                          {label}
                          {speaker.reference ? '' : ' (no audio)'}
                        </option>
                      );
                    })}
                  </select>
                </div>

                <div className="wb-turn-order-actions">
                  <button
                    type="button"
                    className="wb-icon-btn"
                    onClick={() => onMoveTurn(index, 'up')}
                    disabled={isBusy || index === 0}
                    aria-label={`Move line ${lineNumber} up`}
                    title="Move up"
                  >
                    <ArrowUp size={15} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="wb-icon-btn"
                    onClick={() => onMoveTurn(index, 'down')}
                    disabled={isBusy || index === turns.length - 1}
                    aria-label={`Move line ${lineNumber} down`}
                    title="Move down"
                  >
                    <ArrowDown size={15} aria-hidden="true" />
                  </button>
                  {turns.length > MIN_DIALOGUE_LINES && (
                    <button
                      type="button"
                      className="wb-icon-btn"
                      onClick={() => onRemoveTurn(turn.id)}
                      disabled={isBusy}
                      aria-label={`Remove line ${lineNumber}`}
                      title="Remove line"
                    >
                      <Trash2 size={15} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>

              <div className="wb-field">
                <div className="wb-label-row">
                  <label
                    htmlFor={`turn-text-${turn.id}`}
                    className="wb-label"
                  >
                    Line {lineNumber} text
                  </label>
                  <span className="wb-char-counter">
                    {turn.targetText.length.toLocaleString()} /{' '}
                    {MAX_TARGET_TEXT_LENGTH.toLocaleString()}
                  </span>
                </div>
                <textarea
                  id={`turn-text-${turn.id}`}
                  className="wb-textarea"
                  rows={3}
                  maxLength={MAX_TARGET_TEXT_LENGTH}
                  value={turn.targetText}
                  onChange={(e) =>
                    onUpdateTurn(turn.id, { targetText: e.target.value })
                  }
                  placeholder="Enter what this speaker should say..."
                  disabled={isBusy}
                />
              </div>

              <div className="wb-turn-emotion-block">
                <div
                  className="wb-emotion-chips"
                  role="radiogroup"
                  aria-label={`Emotion for line ${lineNumber}`}
                >
                  {EMOTION_OPTIONS.map((option) => {
                    const isSelected = turn.emotion === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        data-emotion={option.id}
                        className={`wb-emotion-chip wb-emotion-chip-compact${
                          isSelected ? ' is-selected' : ''
                        }`}
                        onClick={() => handleSelectEmotion(option.id)}
                        disabled={isBusy}
                      >
                        {isSelected && (
                          <Check size={13} strokeWidth={2.5} aria-hidden="true" />
                        )}
                        <span>{option.label}</span>
                      </button>
                    );
                  })}
                </div>

                {turn.emotion !== 'none' && (
                  <div className="wb-field wb-strength-field">
                    <div className="wb-label-row">
                      <label
                        htmlFor={`turn-strength-${turn.id}`}
                        className="wb-label"
                      >
                        Emotion strength
                      </label>
                      <span className="wb-label-optional">
                        Optional (0 &lt; value &le; 4)
                      </span>
                    </div>
                    <input
                      id={`turn-strength-${turn.id}`}
                      type="number"
                      inputMode="decimal"
                      step="0.05"
                      min="0.01"
                      max="4"
                      className={`wb-input wb-strength-input${
                        !strengthCheck.valid ? ' is-invalid' : ''
                      }`}
                      value={turn.strength}
                      onChange={(e) =>
                        onUpdateTurn(turn.id, { strength: e.target.value })
                      }
                      placeholder={placeholder}
                      disabled={isBusy}
                      aria-invalid={!strengthCheck.valid}
                    />
                    {!strengthCheck.valid && (
                      <p className="wb-inline-error" role="alert">
                        {strengthCheck.error}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="wb-turn-add-row">
        <button
          type="button"
          className="wb-btn wb-btn-secondary"
          onClick={onAddTurn}
          disabled={isBusy || turns.length >= MAX_DIALOGUE_LINES}
        >
          <Plus size={15} aria-hidden="true" />
          <span>Add line</span>
        </button>
      </div>
    </section>
  );
}
