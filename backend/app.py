"""FastAPI interface for the expressive LongCat GPU worker."""
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
import logging
import json
import hmac
import math
import os
import threading
import time
from typing import Annotated
from uuid import uuid4

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

from backend.inference import DEFAULT_STRENGTH, Inference

MAX_AUDIO_BYTES = 20 * 1024 * 1024
MAX_JOBS = 16
MAX_PENDING = 4
TTL_SECONDS = 3600
lock = threading.Lock()
jobs = OrderedDict()
log = logging.getLogger(__name__)

def expire():
    for key, job in list(jobs.items()):
        finished = job.get("finished")
        if finished is not None and time.monotonic() - finished > TTL_SECONDS:
            del jobs[key]

@asynccontextmanager
async def lifespan(app):
    token = os.getenv("LONGCAT_API_KEY", "")
    if len(token) < 24:
        raise RuntimeError("Set LONGCAT_API_KEY to a random secret of at least 24 characters.")
    app.state.token = token
    app.state.engine = await run_in_threadpool(Inference)
    with ThreadPoolExecutor(max_workers=1) as worker:
        app.state.worker = worker
        yield

app = FastAPI(title="LongCat API — ALDG, SADC & Emotion", lifespan=lifespan)
origins = [origin.strip() for origin in os.getenv("LONGCAT_CORS_ORIGINS", "").split(",") if origin.strip()]
if origins:
    app.add_middleware(CORSMiddleware, allow_origins=origins,
                       allow_methods=["GET", "POST"], allow_headers=["Authorization", "Content-Type"])

def require_key(authorization: Annotated[str | None, Header()] = None):
    expected = f"Bearer {app.state.token}".encode()
    if not hmac.compare_digest((authorization or "").encode(), expected):
        raise HTTPException(401, "Invalid or missing API key.", headers={"WWW-Authenticate": "Bearer"})

def run_job(job_id, audio, text=None, transcript=None, emotion=None, strength=None, dialogue=False):
    with lock:
        jobs[job_id]["status"] = "running"
    try:
        wave, metadata = (app.state.engine.generate_dialogue(audio, text) if dialogue else
                          app.state.engine.generate(audio, text, transcript, emotion, strength))
        result = dict(status="succeeded", audio=wave, **metadata)
    except ValueError as exc:
        result = dict(status="failed", error=str(exc))
    except Exception:
        log.exception("Synthesis failed for job %s", job_id)
        result = dict(status="failed", error="Synthesis failed. Check the backend log.")
    with lock:
        jobs[job_id].update(result, finished=time.monotonic())

def job_snapshot(job_id):
    with lock:
        expire()
        if job_id not in jobs:
            raise HTTPException(404, "Job missing or expired.")
        return jobs[job_id].copy()

@app.get("/health")
def health():
    return {"ready": True, "device": app.state.engine.device}

@app.post("/v1/jobs", status_code=202, dependencies=[Depends(require_key)])
def create_job(
    audio: Annotated[UploadFile, File()],
    target_text: Annotated[str, Form()],
    reference_transcript: Annotated[str, Form()] = "",
    emotion: Annotated[str, Form()] = "",
    strength: Annotated[float | None, Form()] = None,
):
    text, transcript = target_text.strip(), reference_transcript.strip()
    emotion = emotion.strip().lower() or None
    if not text or len(text) > 6000 or len(transcript) > 4000:
        raise HTTPException(422, "Provide 1–6000 target characters and up to 4000 transcript characters.")
    if emotion is not None and emotion not in DEFAULT_STRENGTH:
        raise HTTPException(422, "Use anger, happiness, sadness, surprise, or leave emotion empty.")
    if strength is not None and (emotion is None or not math.isfinite(strength) or not 0 < strength <= 4):
        raise HTTPException(422, "Strength must be greater than 0 and at most 4, with an emotion selected.")
    with audio.file as handle:
        data = handle.read(MAX_AUDIO_BYTES + 1)
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(413, "Audio exceeds the 20 MiB limit.")
    if not data:
        raise HTTPException(422, "Upload or record audio first.")

    return enqueue(data, text, transcript, emotion, strength)

def enqueue(*args, **kwargs):
    with lock:
        expire()
        if sum(job["status"] in {"queued", "running"} for job in jobs.values()) >= MAX_PENDING:
            raise HTTPException(429, "The GPU queue is full. Try again shortly.")
        while len(jobs) >= MAX_JOBS:
            oldest_finished = next(key for key, job in jobs.items() if "finished" in job)
            del jobs[oldest_finished]
        job_id = uuid4().hex
        jobs[job_id] = {"job_id": job_id, "status": "queued"}
    app.state.worker.submit(run_job, job_id, *args, **kwargs)
    return {"job_id": job_id, "status": "queued", "status_url": f"/v1/jobs/{job_id}"}

@app.get("/v1/jobs/{job_id}", dependencies=[Depends(require_key)])
def status(job_id: str):
    job = job_snapshot(job_id)
    job.pop("finished", None)
    if job.pop("audio", None) is not None:
        job["audio_url"] = f"/v1/jobs/{job_id}/audio"
    return job

@app.get("/v1/jobs/{job_id}/audio", dependencies=[Depends(require_key)])
def audio_result(job_id: str, download: bool = False):
    job = job_snapshot(job_id)
    if job["status"] != "succeeded":
        raise HTTPException(409, "Audio is not ready.")
    disposition = "attachment" if download else "inline"
    return Response(job["audio"], media_type="audio/wav",
                    headers={"Content-Disposition": f'{disposition}; filename="longcat-{job_id}.wav"',
                             "Cache-Control": "no-store"})

@app.post('/v1/dialogue/jobs', status_code=202, dependencies=[Depends(require_key)])
def create_dialogue_job(
    manifest: Annotated[str, Form()],
    audios: Annotated[list[UploadFile], File()],
):
    # audios are ordered exactly like manifest.speakers.
    try:
        if len(manifest)>800_000: raise ValueError('Manifest too large.')
        obj=json.loads(manifest); speakers=obj['speakers']; lines=obj['lines']
        if not isinstance(speakers,list) or not 2<=len(speakers)<=10 or len(audios)!=len(speakers):
            raise ValueError('Provide 2–10 speakers and one audio per speaker.')
        if not isinstance(lines,list) or not 2<=len(lines)<=100: raise ValueError('Provide 2–100 lines.')
        clean=[]; ids=set()
        for s,f in zip(speakers,audios):
            sid=s['id']; transcript=s.get('reference_transcript','').strip()
            if not isinstance(sid,str) or not sid or len(sid)>100 or sid in ids or len(transcript)>4000:
                raise ValueError('Invalid speaker ID or transcript.')
            ids.add(sid)
            with f.file as handle: data=handle.read(MAX_AUDIO_BYTES+1)
            if not data or len(data)>MAX_AUDIO_BYTES: raise ValueError('Audio must be 1 byte–20 MiB.')
            clean.append(dict(id=sid,transcript=transcript,audio=data))
        turns=[]
        for line in lines:
            sid=line['speaker_id']; target=line['text'].strip(); emo=(line.get('emotion') or '').strip().lower(); strength=line.get('strength')
            if sid not in ids or not target or len(target)>6000: raise ValueError('Invalid speaker or target text.')
            if emo in ('none','neutral',''): emo=None
            if emo is not None and emo not in DEFAULT_STRENGTH: raise ValueError('Invalid emotion.')
            if strength is not None and (emo is None or not isinstance(strength,(int,float)) or not math.isfinite(strength) or not 0<strength<=4): raise ValueError('Invalid strength.')
            turns.append(dict(speaker=sid,target_text=target,emotion=emo,strength=strength))
        used={t['speaker'] for t in turns}
        if len(used)<2: raise ValueError('Use at least two speakers in the dialogue.')
        clean=[s for s in clean if s['id'] in used]
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        raise HTTPException(422,str(exc)) from exc
    return enqueue(clean, turns, dialogue=True)
