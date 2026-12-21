"""Reference EmotionAdaLN inference hooks."""
import contextlib
import functools
import inspect

import torch
from torch import nn
from torch.nn import functional as F

class EmotionAdaLN(nn.Module):
    def __init__(self, tr, n_emotions, use_out_table, apply_to, text_norm_ref, has_split):
        super().__init__()
        mlp = tr.adaln_global_mlp
        lin = [m for m in mlp.modules() if isinstance(m, nn.Linear)][-1]
        self.in_dim, self.out_dim = lin.in_features, lin.out_features
        self.in_table = nn.Embedding(n_emotions, self.in_dim)
        nn.init.zeros_(self.in_table.weight)
        self.out_table = None
        if use_out_table:
            self.out_table = nn.Embedding(n_emotions, self.out_dim); nn.init.zeros_(self.out_table.weight)
        object.__setattr__(self, 'tr', tr)
        object.__setattr__(self, 'mlp', mlp)
        self.ids, self.strength, self._gate = None, 1.0, None
        self.text_norm_ref = text_norm_ref
        self.gate_mode = ('cond_only' if (apply_to == 'cond_only' or (apply_to == 'auto' and has_split)) else 'all')
        self.default_gate_mode = self.gate_mode
        self.hits_in = self.hits_out = 0
        self._handles, self._prev_fwd = [], None

    # ----- batch alignment (explicit; never silently ignored) -----
    def _align(self, e, B, what):
        b = e.shape[0]
        if b == B: return e
        if B % b == 0: return e.repeat(B // b, 1)
        raise RuntimeError(f'EmotionAdaLN: batch mismatch at {what}: emotion batch {b} vs tensor batch {B}')
    def _vec(self, table, B, ndim, last):
        # Mean-center the five emotion embeddings before injection.
        w = table.weight - table.weight.mean(dim=0, keepdim=True)
        e = self._align(F.embedding(self.ids.to(w.device), w), B, 'adaln')
        if self._gate is not None and self._gate.shape[0] == B: e = e * self._gate.to(e.dtype)
        return (e * self.strength).view(B, *([1] * (ndim - 2)), last)
    def _pre(self, module, args):
        if self.ids is None: return None
        x = args[0]
        if x.shape[-1] != self.in_dim: raise RuntimeError(f'AdaLN input last dim {x.shape[-1]} != {self.in_dim}')
        self.hits_in += 1
        return (x + self._vec(self.in_table, x.shape[0], x.dim(), self.in_dim).to(x.dtype),) + tuple(args[1:])
    def _post(self, module, args, output):
        if self.ids is None or self.out_table is None: return None
        if output.shape[-1] != self.out_dim: raise RuntimeError(f'AdaLN output last dim {output.shape[-1]} != {self.out_dim}')
        self.hits_out += 1
        return output + self._vec(self.out_table, output.shape[0], output.dim(), self.out_dim).to(output.dtype)

    def attach(self):
        assert not self._handles, 'already attached'
        self._handles = [self.mlp.register_forward_pre_hook(self._pre), self.mlp.register_forward_hook(self._post)]
        tr = self.tr; self._prev_fwd = tr.__dict__.get('forward'); orig = tr.forward; sig = inspect.signature(orig)
        @functools.wraps(orig)
        def gated(*a, **k):
            self._gate = None
            if self.ids is not None and self.gate_mode == 'cond_only':
                text = sig.bind(*a, **k).arguments['text']
                tn = text.detach().float().flatten(1).norm(dim=1)
                self._gate = (tn > 0.5 * self.text_norm_ref).float().view(-1, 1)
            return orig(*a, **k)
        tr.forward = gated
    def detach(self):
        for h in self._handles: h.remove()
        self._handles = []
        if self._prev_fwd is None:
            if 'forward' in self.tr.__dict__: del self.tr.forward
        else: self.tr.forward = self._prev_fwd

@contextlib.contextmanager
def activate(adapter, emotion_id, strength, device):
    """Apply the exact table treatment used in Finally it worked."""
    tables = (adapter.in_table, adapter.out_table)
    originals = tuple(table.weight.detach().clone() for table in tables)
    try:
        with torch.no_grad():
            for table, original in zip(tables, originals):
                table.weight.sub_(original[:1])
        adapter.ids = torch.tensor([emotion_id], device=device)
        adapter.strength = strength
        yield
    finally:
        adapter.ids, adapter.strength, adapter._gate = None, 1.0, None
        with torch.no_grad():
            for table, original in zip(tables, originals):
                table.weight.copy_(original)
