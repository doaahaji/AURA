<h1 align="center">AURA</h1>

<p align="center"><strong>Adaptive User-conditioned Realistic Audio</strong></p>

<p align="center">
  <a href="#interface"><img alt="Interface" src="https://img.shields.io/badge/Interface-292524?style=flat-square"></a>
  <a href="#architecture"><img alt="Architecture" src="https://img.shields.io/badge/Architecture-292524?style=flat-square"></a>
  <a href="AURA_Backend_Kaggle.ipynb"><img alt="Kaggle notebook" src="https://img.shields.io/badge/Kaggle-Notebook-20BEFF?style=flat-square&logo=kaggle&logoColor=white"></a>
  <a href="#2-start-the-frontend-on-your-laptop"><img alt="Run the frontend" src="https://img.shields.io/badge/Run-Frontend-292524?style=flat-square"></a>
</p>

> Beyond LongCat-AudioDiT: A Unified Framework for Long-Form Expressive Multi-Speaker Cinematic Dialogue Generation

AURA is a voice-cloning workbench built on LongCat-AudioDiT 1B. It takes reference audio and a target script, then produces a downloadable WAV. The Single Voice workflow supports optional emotion control. The Dialogue workflow accepts a separate reference for each speaker and lets the user assign a speaker and an emotion to each turn.

The project addresses three practical limitations of using the base model directly: handling text beyond a single synthesis window, controlling emotional delivery, and keeping speaker identity consistent across a multi-speaker script.

## Interface

![AURA voice-cloning workbench](docs/aura-interface.png)

*Single Voice screen from the supplied frontend.*

## Architecture

| Component | Role |
|---|---|
| LongCat-AudioDiT 1B | Generates speech from reference audio and target text. |
| ALDG | Estimates duration and segments longer requests before assembling the audio. |
| SADC | Processes the dialogue turn by turn, with speaker-specific references and quality checks before assembly. |
| EmotionAdaLN and `checkpoints/best.pt` | Apply emotion conditioning from the ESD-trained adapter. Selecting **None** keeps the base voice without an emotion override. |
| Whisper and SADC quality models | Whisper transcribes a reference when the user leaves the field blank. SADC uses additional ASR and speaker checks to flag segments for review. |

A SADC result flagged `needs_review` can still contain playable audio. That flag describes the quality-check outcome and does not measure emotional accuracy. See [INSTALLATION_SADC.md](INSTALLATION_SADC.md) for dialogue fields and implementation limits.

## Technologies

**Inference and audio**

[![Python](https://img.shields.io/badge/Python-3776AB?style=flat-square&logo=python&logoColor=white)](https://www.python.org/)
[![PyTorch](https://img.shields.io/badge/PyTorch-EE4C2C?style=flat-square&logo=pytorch&logoColor=white)](https://pytorch.org/)
[![NVIDIA CUDA](https://img.shields.io/badge/NVIDIA%20CUDA-477A10?style=flat-square&logo=nvidia&logoColor=white)](https://developer.nvidia.com/cuda-zone)
[![Transformers](https://img.shields.io/badge/Transformers-8A5700?style=flat-square&logo=huggingface&logoColor=white)](https://huggingface.co/docs/transformers/)
[![FFmpeg](https://img.shields.io/badge/FFmpeg-25713A?style=flat-square&logo=ffmpeg&logoColor=white)](https://ffmpeg.org/)

**API**

[![FastAPI](https://img.shields.io/badge/FastAPI-007E72?style=flat-square&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![Uvicorn](https://img.shields.io/badge/Uvicorn-475569?style=flat-square)](https://www.uvicorn.org/)

**Frontend**

[![React](https://img.shields.io/badge/React-20232A?style=flat-square&logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-5948D5?style=flat-square&logo=vite&logoColor=white)](https://vite.dev/)

Audio processing uses librosa and SoundFile. The browser uses MediaRecorder to capture reference clips. You can run the backend on a local CUDA GPU or use the included Kaggle notebook.

## Repository layout

```text
aura/
├── backend/
│   ├── app.py
│   ├── inference.py
│   ├── sadc.py
│   └── requirements.txt
├── checkpoints/
│   └── best.pt
├── docs/
│   └── aura-interface.png
├── frontend/
├── aldg.py
├── config.py
├── emotion_adaln.py
├── evaluation.py
├── longcat_engine.py
├── requirements.txt
├── run.py
├── INSTALLATION_SADC.md
├── AURA_Backend_Kaggle.ipynb
└── README.md
```

## 1. Start the backend

### Option A — Run locally with an NVIDIA GPU

Install Python, Git and FFmpeg, and use a Python environment with a CUDA-enabled build of PyTorch. Commands below are for Windows PowerShell, from the `aura` folder. Use your existing `.venv` if it is already set up. Otherwise create it with `py -3.11 -m venv .venv` and install the CUDA-enabled PyTorch build into that environment. Keep the original ESD-trained checkpoint at `checkpoints/best.pt`.

```powershell
nvidia-smi
ffmpeg -version
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
.\.venv\Scripts\python.exe -c "import torch; assert torch.cuda.is_available(), 'CUDA unavailable'; print(torch.cuda.get_device_name(0))"

$env:LONGCAT_DEVICE = "cuda"
$env:LONGCAT_API_KEY = Read-Host "Enter a private random key (at least 24 characters)"
.\.venv\Scripts\python.exe -m uvicorn backend.app:app --host 127.0.0.1 --port 8000 --workers 1
```

Wait for the server to finish loading, then check `http://127.0.0.1:8000/health`. Expect `{"ready":true,"device":"cuda"}`. Your frontend backend URL is **`http://127.0.0.1:8000`**. The server downloads model weights on first use. Use one worker so it keeps one LongCat model in GPU memory.

### Option B — Run on Kaggle if your laptop has no GPU

1. Import [AURA_Backend_Kaggle.ipynb](AURA_Backend_Kaggle.ipynb) into Kaggle and enable **GPU** and **Internet**.
2. Attach your backend as a **private input dataset**. The notebook accepts either an extracted project folder or a ZIP, with `checkpoints/best.pt` included. Attach reference WAVs only if you want to run the optional API smoke tests.
3. In the configuration cell, edit `INPUT_ROOT` if automatic discovery finds multiple projects. Set the optional reference paths if their filenames differ.
4. Run the startup and route checks before testing synthesis. The notebook checks both `/v1/jobs` and `/v1/dialogue/jobs`.
5. For a test from your laptop, run the optional HTTPS tunnel section. Copy the printed **`LONGCAT_API_URL`** and use the API key configured for that notebook session. The Kaggle session and tunnel must stay running. A new tunnel can give you a different URL.

## 2. Start the frontend on your laptop

Use the existing `frontend/` directory, copy the folder that contains `package.json` and `vite.config.ts` into `aura/frontend/`.

From that folder, copy `.env.example` to `.env.local` (command to do that : `cp .env.example .env.local`) and set:

```dotenv
LONGCAT_API_URL=http://127.0.0.1:8000
LONGCAT_API_KEY=your_private_backend_key
```

For Kaggle or another GPU host, replace the local URL with the reachable **HTTPS base URL**, without `/api`, `/v1` or `/health`. Use the same key as FastAPI. Keep `.env.local` out of Git. The Vite proxy attaches the key upstream.

```powershell
cd frontend
npm install --legacy-peer-deps
npm run dev
```

Open the URL Vite prints. After changing `.env.local`, restart Vite. For a quick connection check, open `/api/health` on the frontend's local origin.

## 3. Generate audio

| Mode | How to test it |
|---|---|
| **Single Voice** | Upload or record a reference, optionally enter its transcript, write a target sentence, and choose an emotion or **None**. Generate, play and download the WAV. |
| **Dialogue** | Add at least two speakers with reference audio. Assign each turn to a speaker, optionally set its emotion, and generate one dialogue WAV. |

AURA uses up to the first **12 seconds** of each reference. If supplied, the transcript should cover that excerpt. Custom emotion strength is optional. The default values are happiness **1.75**, anger **2.0**, sadness **2.0** and surprise **1.25**.

## API quick reference

| Endpoint | Purpose |
|---|---|
| `GET /health` | Reports readiness and the inference device. |
| `POST /v1/jobs` | Submits one Single Voice job with multipart audio and target text. |
| `POST /v1/dialogue/jobs` | Submits one SADC dialogue job with a JSON `manifest` and ordered `audios` fields. |
| `GET /v1/jobs/{job_id}` | Reports job status and returns `audio_url` on success. |
| `GET /v1/jobs/{job_id}/audio` | Streams the assembled WAV. |

Send the bearer key on job requests. For the Dialogue page, the browser should issue one `POST /api/v1/dialogue/jobs` for the entire script. If the browser sends one `POST /api/v1/jobs` per turn, update the Dialogue client to call the SADC endpoint and use the returned WAV. The bundled frontend in the inspected archive still uses that per-turn client flow. FastAPI documentation is available at `/docs`.
