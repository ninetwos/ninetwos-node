import type { NinetwosClient } from '../client.js';
import type { RequestState } from '../types/api.js';
import type { RequestOptions } from './options.js';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export class RequestsResource {
  constructor(private readonly client: NinetwosClient) {}

  /** Retrieve the server-authoritative state of an inference request. */
  retrieve(id: string, options?: RequestOptions): Promise<RequestState> {
    if (!UUID.test(id)) {
      return Promise.reject(new TypeError('Request id must be a UUID.'));
    }
    return this.client._request<RequestState>({
      method: 'GET',
      path: `/v1/requests/${id}`,
      signal: options?.signal,
      timeout: options?.timeout,
      retry: options?.retry,
    });
  }
}