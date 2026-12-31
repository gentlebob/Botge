/** @format */

import fetch, { type RequestInit } from 'node-fetch';

const TIMEOUT_MS = 30_000 as const;

export async function fetchAndJson(url: string, init?: RequestInit): Promise<unknown> {
  const fetched = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), ...init });
  return await fetched.json();
}
