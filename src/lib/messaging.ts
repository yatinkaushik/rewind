import type { RuntimeRequest, RuntimeResponse } from '@/types/messages';

export async function sendRuntimeMessage<T>(request: RuntimeRequest): Promise<T> {
  const response = (await chrome.runtime.sendMessage(request)) as RuntimeResponse<T> | undefined;
  if (!response) {
    throw new Error('No response received from Rewind background worker.');
  }
  if (!response.ok) {
    throw new Error(response.error ?? 'Unknown extension error.');
  }
  return response.data as T;
}
