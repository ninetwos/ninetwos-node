import { NotFoundError } from '../errors.js';
import type { NinetwosClient } from '../client.js';
import { parseModelEntry, parseModelList } from '../model-discovery.js';
import type { RequestOptions } from './options.js';
import type { Model, ModelCapabilities, ModelList } from '../types/api.js';

export class ModelsResource {
  constructor(private readonly client: NinetwosClient) {}

  /**
   * List models that completed public discovery for this credential.
   *
   * The response is validated before it is exposed. Discovery errors and
   * malformed success payloads are surfaced; the SDK never substitutes a
   * bootstrap model or fabricated capability metadata.
   */
  async list(options?: RequestOptions): Promise<ModelList> {
    const payload = await this.client._request<unknown>({
      method: 'GET',
      path: '/v1/models',
      signal: options?.signal,
      timeout: options?.timeout,
      retry: options?.retry,
    });
    return parseModelList(payload);
  }

  /**
   * Find a discoverable model by id.
   *
   * `/v1/models` is the availability authority; there is no single-model
   * endpoint, so this reads the list and returns the matching entry. It never
   * falls back to the first model or a built-in model definition.
   */
  async retrieve(id: string, options?: RequestOptions): Promise<Model> {
    const list = await this.list(options);
    const model = list.data.find((entry) => entry.id === id);
    if (!model) {
      throw new NotFoundError(`Model ${id} is not publicly discoverable for this credential.`, {
        code: 'not_found',
        status: 404,
      });
    }
    return model;
  }

  /** Return the versioned dynamic capability projection for a model. */
  async capabilities(id: string, options?: RequestOptions): Promise<ModelCapabilities> {
    return (await this.retrieve(id, options)).capabilities;
  }
}
