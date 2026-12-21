# LongCat Expressif — Frontend Workbench

A self-contained React + TypeScript + Vite workbench for the `longcat_expressif` voice-cloning API.

## Setup

1. Create `frontend/.env.local` from the template:

```bash
cd frontend
cp .env.example .env.local
```

2. Edit `frontend/.env.local` and set your running GPU backend URL and API key:

```env
LONGCAT_API_URL=https://log-moon-percentage-results.trycloudflare.com
LONGCAT_API_KEY=1o3vadVtXMfauFZJYHyI2vnC5wBLWz8NvY1VsYcYiho
```

> Do **not** add `VITE_` prefixes to these variables and do **not** commit `.env.local` to Git. The Vite dev server reads them server-side only and injects `Authorization: Bearer <LONGCAT_API_KEY>` when proxying `/api/*` requests to `LONGCAT_API_URL`.

3. Install dependencies and start the development server from `frontend/`:

```bash
npm install
npm run dev
```

## How the Backend Proxy Works

- Browser requests target same-origin paths under `/api` (for example, `POST /api/v1/jobs`, `GET /api/v1/jobs/{job_id}`, and `GET /api/v1/jobs/{job_id}/audio`).
- In local development, Vite strips the `/api` prefix, forwards the request to `LONGCAT_API_URL`, and attaches the `Authorization: Bearer <LONGCAT_API_KEY>` header on the server side so the key never enters browser code.
- **Production / Hosted Builds**: `vite build` produces static assets without a Node proxy server. If you deploy the built `dist/` bundle behind a web server or CDN (such as Nginx, Caddy, Cloudflare Workers, or a Node/Express server), configure an equivalent server-side reverse proxy for `/api` that strips `/api`, forwards to `LONGCAT_API_URL`, and attaches `Authorization: Bearer <LONGCAT_API_KEY>`.

## Scripts

- `npm run dev` — start the Vite dev server with `/api` proxy
- `npm run build` — type-check and build production static assets
- `npm run lint` — run `tsc --noEmit`
- `npm run preview` — preview the production build locally
