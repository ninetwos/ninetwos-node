import type { NinetwosClient } from '../client.js';
import type { UsageList, UsageQuery } from '../types/api.js';
import type { RequestOptions } from './options.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function validDay(value: string): boolean {
  if (!DAY.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export class UsageResource {
  constructor(private readonly client: NinetwosClient) {}

  /**
   * List metered usage and the authoritative aggregate for the same window.
   * `from` and `to` are inclusive UTC dates.
   */
  list(query?: UsageQuery, options?: RequestOptions): Promise<UsageList> {
    if (query?.from !== undefined && !validDay(query.from)) {
      return Promise.reject(new TypeError('usage.from must be a valid UTC date in YYYY-MM-DD format.'));
    }
    if (query?.to !== undefined && !validDay(query.to)) {
      return Promise.reject(new TypeError('usage.to must be a valid UTC date in YYYY-MM-DD format.'));
    }
    if (query?.from && query?.to && query.from > query.to) {
      return Promise.reject(new TypeError('usage.from must be on or before usage.to.'));
    }
    return this.client._request<UsageList>({
      method: 'GET',
      path: '/v1/usage',
      query: { from: query?.from, to: query?.to, key: query?.key },
      signal: options?.signal,
      timeout: options?.timeout,
      retry: options?.retry,
    });
  }
}