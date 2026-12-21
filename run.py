"""Run expressive LongCat from a Python terminal."""
import argparse
import json
from pathlib import Path
import subprocess
import sys

from config import CHECKPOINT_PATH, EMOTIONS, LONGCAT_COMMIT, LONGCAT_REPO, REFERENCE_SECONDS, WHISPER_MODEL

PROJECT = Path(__file__).resolve().parent

def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", type=Path, required=True, help="Reference audio file")
    text = parser.add_mutually_exclusive_group(required=True)
    text.add_argument("--text", help="Target text to speak")
    text.add_argument("--text-file", type=Path, help="UTF-8 file containing the target text")
    parser.add_argument("--reference-text", help="Verified transcript of the reference excerpt")
    parser.add_argument("--checkpoint", type=Path, default=PROJECT / CHECKPOINT_PATH)
    parser.add_argument("--emotion", choices=EMOTIONS, default="happiness")
    parser.add_argument("--device", choices=("auto", "cpu", "cuda"), default="auto")
    parser.add_argument("--output-dir", type=Path, default=PROJECT / "outputs")
    parser.add_argument("--baseline", action="store_true", help="Also generate a non-emotional baseline")
    return parser.parse_args()

def prepare_longcat():
    repo = PROJECT / ".longcat-source"
    try:
        if not (repo / ".git").is_dir():
            subprocess.run(["git", "clone", LONGCAT_REPO, str(repo)], check=True)
        subprocess.run(["git", "-C", str(repo), "checkout", "--detach", LONGCAT_COMMIT], check=True)
    except FileNotFoundError as error:
        raise SystemExit("Install Git and reopen the terminal before running this command.") from error
    sys.path.insert(0, str(repo))

def main():
    args = parse_args()
    for path in (args.reference, args.checkpoint, args.text_file):
        if path is not None and not path.is_file():
            raise SystemExit(f"File not found: {path.resolve()}")
    text = (args.text_file.read_text(encoding="utf-8-sig") if args.text_file else args.text).strip()
    if not text:
        raise SystemExit("The target text is empty.")

    import librosa
    import numpy as np
    import soundfile as sf
    import torch

    from aldg import render_long
    from evaluation import Whisper, evaluate
    from longcat_engine import LongCatEngine, load_checkpoint

    device = args.device
    if device == "auto":
        device = "cuda" if torch.cuda.is_available() else "cpu"
    if device == "cuda" and not torch.cuda.is_available():
        raise SystemExit("CUDA is unavailable in this Python environment.")
    print(f"Device: {device}", flush=True)
    state = load_checkpoint(args.checkpoint)
    prepare_longcat()
    engine = LongCatEngine(state, device=device)
    asr = Whisper(WHISPER_MODEL)
    reference, _ = librosa.load(args.reference, sr=engine.sr, mono=True,
                                duration=REFERENCE_SECONDS, dtype=np.float32)
    if not reference.size or not np.isfinite(reference).all() or np.max(np.abs(reference)) < 1e-5:
        raise SystemExit("The reference audio is empty, silent or invalid.")
    recognition = asr.transcribe(reference, engine.sr, timestamps=True)
    transcript = (args.reference_text or recognition["text"]).strip()
    if not transcript:
        raise SystemExit("No reference transcript was found. Supply --reference-text for the reference excerpt.")
    print(f"Reference transcript: {transcript}")
    args.output_dir.mkdir(parents=True, exist_ok=True)
    (args.output_dir / "reference_transcript.txt").write_text(transcript + "\n", encoding="utf-8")

    outputs = {}
    for emotion in ([args.emotion, None] if args.baseline else [args.emotion]):
        label = emotion or "baseline"
        wave, manifest = render_long(engine, asr, text, reference, transcript, recognition, emotion)
        path = args.output_dir / f"{label}.wav"
        sf.write(path, wave, engine.sr, subtype="FLOAT")
        print(f"Saved {path.resolve()}", flush=True)
        (args.output_dir / f"{label}_segments.json").write_text(
            json.dumps(manifest, indent=2), encoding="utf-8")
        outputs[label] = wave
    if args.baseline:
        evaluate(outputs, text, engine.sr, asr, args.output_dir / "comparison.csv")

if __name__ == "__main__":
    main()
