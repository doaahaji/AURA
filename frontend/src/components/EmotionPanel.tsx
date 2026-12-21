import { useId } from 'react';
import { Check } from 'lucide-react';
import type { EmotionId } from '../types/longcat';
import {
  EMOTION_OPTIONS,
  getEmotionDefaultPlaceholder,
  validateStrength,
} from '../utils/longcat';

interface EmotionPanelProps {
  emotion: EmotionId;
  strength: string;
  isBusy: boolean;
  onSelectEmotion: (emotion: EmotionId) => void;
  onChangeStrength: (value: string) => void;
}

export function EmotionPanel({
  emotion,
  strength,
  isBusy,
  onSelectEmotion,
  onChangeStrength,
}: EmotionPanelProps) {
  const strengthId = useId();
  const strengthCheck = validateStrength(emotion, strength);
  const placeholder = getEmotionDefaultPlaceholder(emotion);

  return (
    <section className="wb-card" aria-labelledby="emotion-heading">
      <div className="wb-card-header">
        <h2 id="emotion-heading" className="wb-heading">
          Emotion
        </h2>
      </div>

      <div
        className="wb-emotion-chips"
        role="radiogroup"
        aria-label="Emotion"
      >
        {EMOTION_OPTIONS.map((option) => {
          const isSelected = emotion === option.id;
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              data-emotion={option.id}
              className={`wb-emotion-chip${isSelected ? ' is-selected' : ''}`}
              onClick={() => onSelectEmotion(option.id)}
              disabled={isBusy}
            >
              {isSelected && (
                <Check size={14} strokeWidth={2.5} aria-hidden="true" />
              )}
              <span>{option.label}</span>
            </button>
          );
        })}
      </div>

      {emotion !== 'none' && (
        <div className="wb-field wb-strength-field">
          <div className="wb-label-row">
            <label htmlFor={strengthId} className="wb-label">
              Emotion strength
            </label>
            <span className="wb-label-optional">Optional (0 &lt; value &le; 4)</span>
          </div>
          <input
            id={strengthId}
            type="number"
            inputMode="decimal"
            step="0.05"
            min="0.01"
            max="4"
            className={`wb-input wb-strength-input${
              !strengthCheck.valid ? ' is-invalid' : ''
            }`}
            value={strength}
            onChange={(e) => onChangeStrength(e.target.value)}
            placeholder={placeholder}
            disabled={isBusy}
            aria-invalid={!strengthCheck.valid}
          />
          {!strengthCheck.valid ? (
            <p className="wb-inline-error" role="alert">
              {strengthCheck.error}
            </p>
          ) : (
            <p className="wb-helper-text">
              Leave blank to use the default ({placeholder}).
            </p>
          )}
        </div>
      )}
    </section>
  );
}
