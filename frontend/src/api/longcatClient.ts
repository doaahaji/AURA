import type { JobCreateResponse, JobStatusResponse } from '../types/longcat';
import { normalizeProxyPath, parseApiError } from '../utils/longcat';

async function readResponsePayload(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

async function submitJobFormData(
  endpoint: string,
  formData: FormData,
  signal?: AbortSignal
): Promise<JobCreateResponse> {
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      body: formData,
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw new Error(
      'Unable to reach the LongCat backend through /api. Verify the backend server is running and LONGCAT_API_URL is configured in frontend/.env.local.'
    );
  }

  const payload = await readResponsePayload(response);

  if (!response.ok) {
    throw new Error(parseApiError(response.status, payload));
  }

  if (!payload || typeof payload !== 'object' || !('job_id' in payload)) {
    throw new Error('Unexpected response from backend when submitting job.');
  }

  return payload as JobCreateResponse;
}

export async function createVoiceJob(
  formData: FormData,
  signal?: AbortSignal
): Promise<JobCreateResponse> {
  return submitJobFormData('/api/v1/jobs', formData, signal);
}

export async function createDialogueJob(
  formData: FormData,
  signal?: AbortSignal
): Promise<JobCreateResponse> {
  return submitJobFormData('/api/v1/dialogue/jobs', formData, signal);
}


export async function fetchJobStatus(
  jobId: string,
  statusUrl?: string,
  signal?: AbortSignal
): Promise<JobStatusResponse> {
  const endpoint = statusUrl
    ? normalizeProxyPath(statusUrl)
    : `/api/v1/jobs/${encodeURIComponent(jobId)}`;

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'GET',
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw new Error(
      'Lost connection to the LongCat backend while checking job status. You can retry without losing your inputs.'
    );
  }

  const payload = await readResponsePayload(response);

  if (!response.ok) {
    throw new Error(parseApiError(response.status, payload));
  }

  if (!payload || typeof payload !== 'object' || !('status' in payload)) {
    throw new Error('Unexpected job status payload from backend.');
  }

  return payload as JobStatusResponse;
}

export async function fetchJobAudioBlob(
  audioUrl: string,
  signal?: AbortSignal
): Promise<Blob> {
  const endpoint = normalizeProxyPath(audioUrl);

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'GET',
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw new Error('Failed to download the generated WAV audio from the backend.');
  }

  if (!response.ok) {
    const payload = await readResponsePayload(response);
    throw new Error(parseApiError(response.status, payload));
  }

  return response.blob();
}
