"""One persistent LongCat instance per backend process."""
from collections import OrderedDict
import hashlib
import io
import math
import os
from pathlib import Path
import subprocess
import tempfile

from config import CHECKPOINT_PATH, REFERENCE_SECONDS, WHISPER_MODEL
from run import PROJECT, prepare_longcat

DEFAULT_STRENGTH = dict(happiness=1.75, surprise=1.25, anger=2.0, sadness=2.0)

def audio_format(data):
    if data.startswith((b"RIFF", b"RF64")) and data[8:12] == b"WAVE":
        return "wav"
    if data.startswith(b"ID3") or (len(data) >= 2 and data[0] == 255 and data[1] & 224 == 224):
        return "mp3"
    if data.startswith(b"\x1a\x45\xdf\xa3"):
        return "matroska"
    if data.startswith(b"OggS"):
        return "ogg"
    if data[4:8] == b"ftyp":
        return "mov"
    raise ValueError("Use WAV, MP3, or a browser recording in WebM, Ogg or MP4.")

class Inference:
    def __init__(self):
        import numpy as np
        import soundfile as sf
        import torch

        from aldg import estimate_duration, render_long, speaker_rate
        from evaluation import Whisper
        from longcat_engine import LongCatEngine, load_checkpoint

        self.np, self.sf = np, sf
        self.estimate_duration, self.render_long, self.speaker_rate = estimate_duration, render_long, speaker_rate
        self.whisper_class = Whisper
        self.asr = None
        self.cache = OrderedDict()
        self.device = os.getenv("LONGCAT_DEVICE", "cuda")
        if self.device not in {"cuda", "cpu"}:
            raise ValueError("LONGCAT_DEVICE must be cuda or cpu.")
        if self.device == "cuda" and not torch.cuda.is_available():
            raise RuntimeError("PyTorch cannot see a CUDA GPU. Start this backend on a GPU host.")
        checkpoint = Path(os.getenv("LONGCAT_CHECKPOINT", str(PROJECT / CHECKPOINT_PATH)))
        state = load_checkpoint(checkpoint)
        prepare_longcat()
        self.engine = LongCatEngine(state, device=self.device)
        self.engine.duration_settings = {**self.engine.duration_settings, "context_seconds": 0.0}

    def reference(self, audio):
        key = hashlib.sha256(audio).hexdigest()
        if key in self.cache:
            self.cache.move_to_end(key)
            return self.cache[key]

        fmt = audio_format(audio)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "input.audio"
            path.write_bytes(audio)
            try:
                decoded = subprocess.run([
                    "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe",
                    "-f", fmt, "-i", str(path), "-t", str(REFERENCE_SECONDS), "-vn",
                    "-map", "0:a:0", "-ac", "1", "-ar", str(self.engine.sr), "-f", "f32le", "pipe:1",
                ], capture_output=True, timeout=20, check=True).stdout
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
                raise ValueError("The recording could not be decoded.") from exc
        wave = self.np.frombuffer(decoded, dtype="<f4").copy()
        if len(wave) < self.engine.sr // 2 or not self.np.isfinite(wave).all() or self.np.max(self.np.abs(wave)) < 1e-5:
            raise ValueError("The reference must contain at least half a second of audible speech.")
        cached = [wave, None]
        self.cache[key] = cached
        if len(self.cache) > 24:
            self.cache.popitem(last=False)
        return cached

    def prepare_reference(self, audio, transcript):
        cached = self.reference(audio)
        reference = cached[0]
        recognition = {}
        if not transcript:
            if cached[1] is None:
                if self.asr is None:
                    self.asr = self.whisper_class(WHISPER_MODEL)
                cached[1] = self.asr.transcribe(reference, self.engine.sr, timestamps=True)
            recognition = cached[1]
            transcript = recognition["text"].strip()
        if not transcript:
            raise ValueError("Whisper found no transcript. Enter the words spoken in the reference.")

        return reference, transcript, recognition

    def generate_dialogue(self, speakers, lines):
        if not hasattr(self, "sadc"):
            from backend.sadc import SADC
            self.sadc = SADC(self)
        return self.sadc.generate(speakers, lines)

    def generate(self, audio, target, transcript, emotion, strength):
        reference, transcript, recognition = self.prepare_reference(audio, transcript)
        engine = self.engine
        engine.strength = DEFAULT_STRENGTH.get(emotion, 2.0) if strength is None else strength
        rate = self.speaker_rate(reference, engine.sr, transcript, recognition)
        params = engine.duration_settings
        seconds = max(0.5, self.estimate_duration(target, rate, engine.weights) + params["pad_seconds"])
        free_frames = engine.max_frames - engine.prompt_frames(reference)
        short = (seconds <= params["segment_seconds"] + params["pad_seconds"]
                 and math.ceil(seconds * engine.sr / engine.hop) <= free_frames)

        if short:
            # One direct LongCat call. The duration estimate is used without segmentation.
            wave = engine.synthesize(target, reference, transcript, seconds, emotion)
            segments = 1
        else:
            # Context is disabled, so the long renderer never calls Whisper on segment tails.
            wave, manifest = self.render_long(engine, None, target, reference, transcript, recognition, emotion)
            segments = len(manifest)
        peak = float(self.np.max(self.np.abs(wave)))
        if not math.isfinite(peak) or peak < 1e-5:
            raise RuntimeError("The model produced invalid or silent audio.")
        if peak > 0.99:
            wave = wave * (0.99 / peak)
        output = io.BytesIO()
        self.sf.write(output, wave, engine.sr, format="WAV", subtype="PCM_16")
        return output.getvalue(), dict(
            route="longcat" if short else "aldg", segments=segments,
            transcript=transcript, emotion=emotion, strength=engine.strength if emotion else None,
            duration_seconds=round(len(wave) / engine.sr, 3),
        )
