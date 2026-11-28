import type { AlertRecord } from '../../shared/types';

let memoryToken: string | null = null;

export function setAuthToken(token: string | null): void {
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function apiRequest<T>(
  endpoint: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (memoryToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(endpoint, {
    ...options,
    headers,
  });

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const data = (await response.json()) as { error?: string };
      if (data.error) message = data.error;
    } catch {
      // ignore parse failure
    }
    throw new ApiError(message, response.status);
  }

  return (await response.json()) as T;
}

export async function downloadAuthenticatedCsv(endpoint: string, filename: string): Promise<void> {
  const headers: Record<string, string> = {};
  if (memoryToken) {
    headers.Authorization = `Bearer ${memoryToken}`;
  }
  const response = await fetch(endpoint, { headers });
  if (!response.ok) {
    throw new Error('Failed to export CSV report.');
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * Triggers Browser Notification and Web Speech Synthesis TTS alert when enabled.
 */
export function dispatchOperationalAlertFeedback(
  alert: AlertRecord,
  options: { browserNotifications: boolean; voiceAlerts: boolean }
): void {
  if (options.browserNotifications && typeof window !== 'undefined' && 'Notification' in window) {
    if (Notification.permission === 'granted') {
      new Notification(`TARA ${alert.severity.toUpperCase()} — ${alert.alertCode}`, {
        body: `${alert.title}: ${alert.description}`,
      });
    }
  }

  if (options.voiceAlerts && typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      const utterance = new SpeechSynthesisUtterance(
        `TARA ${alert.severity} alert. ${alert.title}.`
      );
      utterance.rate = 1.02;
      utterance.pitch = 0.95;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
    } catch {
      // Speech synthesis unavailable in headless or restricted browsers
    }
  }
}
