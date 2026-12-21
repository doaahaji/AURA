"""S3 ALDG: speaker-rate duration estimates and rolling reference context."""
import math
import re

import jiwer
import librosa
import numpy as np

from evaluation import normalize

def count_syllables(text):
    count = 0
    for word in re.findall(r"[a-z]+|\d+", text.lower()):
        if word.isdigit():
            count += 2 * len(word)
            continue
        vowels = len(re.findall(r"[aeiouy]+", word))
        if vowels > 1 and word.endswith("e") and not word.endswith(("le", "ee")):
            vowels -= 1
        count += max(1, vowels)
    return count

def estimate_duration(text, rate, weights):
    core = text.strip().rstrip(".,!?;:")
    base = max(1, count_syllables(text)) / rate
    features = (base, len(re.findall(r"[,;:]", core)), len(re.findall(r"[.!?]", core)), 1)
    return max(sum(weight * value for weight, value in zip(weights, features)), 0.5 * base)

def segment_text(text, predict, limit):
    units = []
    for sentence in re.split(r"(?<=[.!?])\s+", " ".join(text.split())):
        if predict(sentence) <= limit:
            units.append(sentence)
            continue
        for clause in re.split(r"(?<=[,;:])\s+", sentence):
            units.extend([clause] if predict(clause) <= limit else clause.split())
    segments, current = [], ""
    for unit in filter(None, units):
        if predict(unit) > limit:
            raise ValueError(f"Segment budget too short for {unit!r}.")
        candidate = f"{current} {unit}".strip()
        if current and predict(candidate) > limit:
            segments.append(current)
            current = unit
        else:
            current = candidate
    if current:
        segments.append(current)
    return segments

def timed_words(result):
    words = []
    for chunk in result.get("chunks", []):
        start, end = chunk["timestamp"]
        if start is not None and end is not None and end > start and chunk["text"].strip():
            words.append((chunk["text"].strip(), start, end))
    return words

def speaker_rate(wave, sr, transcript, recognition):
    words = timed_words(recognition)
    if words and words[-1][2] > words[0][1]:
        seconds = words[-1][2] - words[0][1]
    else:
        trimmed, _ = librosa.effects.trim(wave, top_db=40)
        seconds = len(trimmed) / sr
    syllables = count_syllables(transcript)
    if not syllables or seconds <= 0:
        raise ValueError("The reference needs a usable English transcript.")
    return syllables / seconds

def trim_edges(wave, sr):
    _, (start, end) = librosa.effects.trim(wave, top_db=35)
    keep = round(0.08 * sr)
    return wave[max(0, start - keep):min(len(wave), end + keep)]

def extract_tail(wave, text, sr, asr, seconds):
    result = asr.transcribe(wave, sr, timestamps=True)
    hypothesis = normalize(result["text"])
    if not hypothesis or jiwer.wer(normalize(text), hypothesis) > 0.40:
        return None
    words = timed_words(result)
    if not words:
        return None
    end = words[-1][2]
    tail = [word for word in words if word[1] >= end - seconds]
    if len(tail) < 3:
        return None
    start_sample = max(0, int((tail[0][1] - 0.05) * sr))
    end_sample = min(len(wave), int((end + 0.1) * sr))
    return wave[start_sample:end_sample], " ".join(w[0] for w in tail)

def assemble(pieces, sr, pause, fade):
    result = pieces[0]
    for wave in pieces[1:]:
        previous = np.concatenate((result, np.zeros(round(pause * sr), dtype=np.float32)))
        overlap = min(round(fade * sr), len(previous), len(wave))
        if overlap:
            ramp = np.linspace(0, 1, overlap, dtype=np.float32)
            mix = previous[-overlap:] * (1 - ramp) + wave[:overlap] * ramp
            result = np.concatenate((previous[:-overlap], mix, wave[overlap:]))
        else:
            result = np.concatenate((previous, wave))
    return result

def render_long(engine, asr, text, reference, transcript, recognition, emotion):
    sr = engine.sr
    params = engine.duration_settings
    if len(engine.weights) != 4 or not all(math.isfinite(value) for value in engine.weights):
        raise ValueError("ADP needs four finite coefficients.")
    rate = speaker_rate(reference, sr, transcript, recognition)
    def predict(segment):
        return estimate_duration(segment, rate, engine.weights)
    ref_frames = engine.prompt_frames(reference)
    limit = min(params["segment_seconds"],
                (engine.max_frames - ref_frames - 1) * engine.hop / sr - params["pad_seconds"])
    if limit <= 0:
        raise ValueError("The reference fills LongCat's inference window.")
    segments = segment_text(text, predict, limit)
    if not segments:
        raise ValueError("The target text is empty.")
    pieces, manifest, tail = [], [], None
    for index, segment in enumerate(segments, 1):
        seconds = predict(segment) + params["pad_seconds"]
        prompt, prompt_text = reference, transcript
        rolling = False
        if tail is not None:
            tail_audio, tail_text = tail
            candidate = np.concatenate((reference, np.zeros(round(0.15 * sr), dtype=np.float32), tail_audio))
            required = engine.prompt_frames(candidate) + math.ceil(seconds * sr / engine.hop)
            if required <= engine.max_frames:
                prompt, prompt_text = candidate, f"{transcript} {tail_text}"
                rolling = True
        wave = trim_edges(engine.synthesize(segment, prompt, prompt_text, seconds, emotion), sr)
        if not len(wave) or np.max(np.abs(wave)) < 1e-5:
            raise ValueError(f"Segment {index} is silent.")
        pieces.append(wave)
        manifest.append(dict(segment=index, text=segment, estimated_seconds=seconds,
                             actual_seconds=len(wave)/sr, used_rolling_context=rolling))
        print(f"{emotion or 'baseline'} | {index}/{len(segments)} | {len(wave)/sr:.2f}s")
        tail = (extract_tail(wave, segment, sr, asr, params["context_seconds"])
                if index < len(segments) and params["context_seconds"] > 0 else None)
    return assemble(pieces, sr, params["pause_seconds"], params["fade_seconds"]), manifest
