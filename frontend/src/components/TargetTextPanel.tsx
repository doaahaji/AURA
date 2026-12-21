import { useId } from 'react';
import { MAX_TARGET_TEXT_LENGTH } from '../utils/longcat';

interface TargetTextPanelProps {
  value: string;
  isBusy: boolean;
  onChange: (value: string) => void;
}

export function TargetTextPanel({ value, isBusy, onChange }: TargetTextPanelProps) {
  const inputId = useId();
  const charCount = value.length;

  return (
    <section className="wb-card" aria-labelledby={inputId}>
      <div className="wb-card-header wb-card-header-row">
        <label htmlFor={inputId} className="wb-heading">
          What should the voice say?
        </label>
        <span
          className="wb-char-counter"
          aria-live="polite"
          data-testid="target-text-counter"
        >
          {charCount.toLocaleString()} / {MAX_TARGET_TEXT_LENGTH.toLocaleString()}
        </span>
      </div>

      <textarea
        id={inputId}
        className="wb-textarea wb-target-textarea"
        rows={5}
        maxLength={MAX_TARGET_TEXT_LENGTH}
        required
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Enter the exact words you want the cloned voice to speak..."
        disabled={isBusy}
      />
    </section>
  );
}
