"""Load the frozen LongCat backbone and render one segment per call."""
from contextlib import nullcontext
import inspect
import math
from pathlib import Path

import numpy as np
import torch
from transformers import AutoTokenizer

from config import ADP_WEIGHTS, DURATION, EMOTION_STRENGTH, EMOTIONS, LONGCAT_COMMIT
from emotion_adaln import EmotionAdaLN, activate

BUNDLE_FORMAT = "longcat_expressif_v1"

def load_checkpoint(path):
    state = torch.load(path, map_location="cpu", weights_only=True)
    if not isinstance(state, dict) or not {"emotion", "meta"} <= state.keys():
        raise ValueError("Use best.pt from the Finally it worked training notebook or a project bundle.")
    if tuple(state["meta"]["emotions"]) != EMOTIONS:
        raise ValueError("The checkpoint emotion mapping is incompatible.")
    if state.get("format") == BUNDLE_FORMAT and state["longcat_commit"] != LONGCAT_COMMIT:
        raise ValueError("The bundle requires a different LongCat revision.")
    return state

def export_bundle(path, state, weights, duration_settings, strength):
    """Package adapter weights and duration settings for this project's loader."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    torch.save(dict(format=BUNDLE_FORMAT, emotion=state["emotion"], meta=state["meta"],
                    adp_weights=list(map(float, weights)), duration=dict(duration_settings),
                    strength=float(strength), longcat_commit=LONGCAT_COMMIT), temporary)
    temporary.replace(path)
    return path

class LongCatEngine:
    def __init__(self, state, device="cuda"):
        from audiodit import AudioDiTModel

        self.device = torch.device(device)
        if self.device.type == "cuda" and not torch.cuda.is_available():
            raise RuntimeError("CUDA is unavailable in this PyTorch environment. Use --device cpu, a CUDA-enabled PyTorch installation, or Colab.")
        meta = state["meta"]
        settings = meta["cfg"]
        self.seed = int(settings["GEN_SEED"])
        self.steps = int(settings["STEPS"])
        self.cfg = float(settings["CFG_STRENGTH"])
        self.guidance = settings["GUIDANCE"]
        self.strength = float(state.get("strength", EMOTION_STRENGTH))
        self.weights = state.get("adp_weights", ADP_WEIGHTS)
        self.duration_settings = state.get("duration", DURATION)
        self.model = AudioDiTModel.from_pretrained(settings["MODEL_NAME"]).to(self.device)
        self.model.eval().requires_grad_(False)
        if self.device.type == "cuda":
            self.model.vae.to_half()
        self.tokenizer = AutoTokenizer.from_pretrained(self.model.config.text_encoder_model)
        self.sr = self.model.config.sampling_rate
        self.hop = self.model.config.latent_hop
        self.max_frames = int(self.model.config.max_wav_duration * self.sr // self.hop)
        self.transformer = self.model.transformer
        self.adapter = None
        self.emotion_weights = state["emotion"]
        mode = settings.get("EMOTION_APPLY_TO", "auto")
        split = meta.get("probe", {}).get("has_cond_uncond_split")
        self.gate = ("cond_only" if str(split).lower() == "true" else "all") if mode == "auto" and split is not None else mode

    def prompt_frames(self, wave):
        return math.ceil(len(wave) / self.hop)

    @torch.inference_mode()
    def synthesize(self, target, prompt_wave, prompt_text, seconds, emotion=None):
        prompt = torch.as_tensor(prompt_wave, device=self.device, dtype=torch.float32)[None, None]
        inputs = self.tokenizer([f"{prompt_text} {target}"], padding="longest", return_tensors="pt").to(self.device)
        duration = self.prompt_frames(prompt_wave) + max(1, math.ceil(seconds * self.sr / self.hop))
        if duration > self.max_frames:
            raise ValueError(f"LongCat window exceeded ({duration} > {self.max_frames} frames).")

        def run():
            devices = [torch.cuda.current_device()] if self.device.type == "cuda" else []
            with torch.random.fork_rng(devices=devices):
                torch.manual_seed(self.seed)
                return self.model(input_ids=inputs.input_ids, attention_mask=inputs.attention_mask,
                                  prompt_audio=prompt, duration=duration, steps=self.steps,
                                  cfg_strength=self.cfg, guidance_method=self.guidance).waveform

        if emotion is not None and self.adapter is None:
            signature = inspect.signature(self.transformer.forward)
            norms = []

            def observe(module, args, kwargs):
                text = signature.bind(*args, **kwargs).arguments["text"]
                norms.extend(text.detach().float().flatten(1).norm(dim=1).cpu().tolist())

            probe = self.transformer.register_forward_pre_hook(observe, with_kwargs=True)
            try:
                run()
            finally:
                probe.remove()
            if not norms or max(norms) <= 0:
                raise RuntimeError("Could not observe text conditioning.")
            has_split = min(norms) < 0.5 * max(norms)
            if self.gate == "cond_only" and not has_split:
                raise RuntimeError("The checkpoint expects conditional-only guidance.")
            self.adapter = EmotionAdaLN(self.transformer, len(EMOTIONS), True,
                                        self.gate, max(norms), has_split).to(self.device)
            self.adapter.load_state_dict(self.emotion_weights, strict=True)
            self.adapter.eval().requires_grad_(False)
            self.adapter.attach()

        # Update the reference norm for each segment because its text length changes.
        if emotion is not None and self.adapter.gate_mode == "cond_only":
            embedding = self.model.encode_text(inputs.input_ids, inputs.attention_mask)
            self.adapter.text_norm_ref = float(embedding.float().flatten(1).norm(dim=1).max())
        condition = nullcontext() if emotion is None else activate(
            self.adapter, EMOTIONS.index(emotion), self.strength, self.device
        )
        with condition:
            wave = run().squeeze().float().cpu().numpy()
        if wave.ndim != 1 or not wave.size or not np.isfinite(wave).all():
            raise RuntimeError("Invalid generated waveform.")
        return wave
