import type { NinetwosClient } from '../client.js';
import type { RequestOptions } from './options.js';
import type { ModelList } from '../types/api.js';

export class ModelsResource {
  constructor(private readonly client: NinetwosClient) {}

  /** List models that completed public discovery for this credential. */
  list(options?: RequestOptions): Promise<ModelList> {
    return this.client._request<ModelList>({
      method: 'GET',
      path: '/v1/models',
      signal: options?.signal,
      timeout: options?.timeout,
      retry: options?.retry,
    });
  }
}