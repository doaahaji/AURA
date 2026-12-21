"""Whisper transcription and baseline comparisons."""
import csv
import re

import jiwer
import librosa
from transformers import pipeline

def normalize(text):
    return " ".join(re.findall(r"[a-z0-9]+(?:'[a-z]+)?", text.lower()))

class Whisper:
    def __init__(self, model_id):
        self.asr = pipeline("automatic-speech-recognition", model=model_id, device=-1)

    def transcribe(self, wave, sr, timestamps=False):
        samples = librosa.resample(wave, orig_sr=sr, target_sr=16000) if sr != 16000 else wave
        options = {"return_timestamps": "word"} if timestamps else {}
        if len(samples) > 30 * 16000:
            options["chunk_length_s"] = 25
        return self.asr({"raw": samples, "sampling_rate": 16000}, **options)

def evaluate(outputs, text, sr, asr, path):
    rows = []
    for condition, wave in outputs.items():
        hypothesis = asr.transcribe(wave, sr)["text"].strip()
        rows.append(dict(condition=condition, duration_seconds=len(wave) / sr,
                         wer=jiwer.wer(normalize(text), normalize(hypothesis)),
                         transcript=hypothesis))
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=rows[0].keys())
        writer.writeheader()
        writer.writerows(rows)
    return rows
