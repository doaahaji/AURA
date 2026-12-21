"""Default settings for inference on Colab."""
from pathlib import Path

LONGCAT_REPO = "https://github.com/meituan-longcat/LongCat-AudioDiT.git"
LONGCAT_COMMIT = "183bddedf1fd106431f0a36cf45f7be2d9b6d751"
CHECKPOINT_PATH = Path("checkpoints/best.pt")
OUTPUT_DIR = Path("outputs")
EMOTIONS = ("neutral", "happiness", "anger", "sadness", "surprise")
WHISPER_MODEL = "openai/whisper-small.en"
REFERENCE_SECONDS = 12.0
EMOTION_STRENGTH = 2.0
# Rounded coefficients printed by the original ALDG notebook.
# Replace with ADP_FINAL.w.tolist() from that notebook to use full precision.
ADP_WEIGHTS = (1.031, -0.072, 0.168, 0.019)
DURATION = dict(segment_seconds=20.0, context_seconds=4.0, pad_seconds=0.25,
                pause_seconds=0.20, fade_seconds=0.04)
