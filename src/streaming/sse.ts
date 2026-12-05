export interface ServerSentEvent {
  event: string;
  id: string;
  data: string;
}

export class SSEIdleTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SSEIdleTimeoutError';
  }
}

export interface SSEParseOptions {
  signal?: AbortSignal;
  idleTimeoutMs?: number;
}

async function readWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleTimeoutMs: number | undefined,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (idleTimeoutMs === undefined || idleTimeoutMs <= 0) return reader.read();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void reader.cancel().catch(() => undefined);
          reject(new SSEIdleTimeoutError(`No SSE data received for ${idleTimeoutMs}ms.`));
        }, idleTimeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Minimal, allocation-conscious SSE decoder.
 *
 * Supports CRLF/LF/CR, multi-line data, comments/heartbeats, `event` and `id`
 * fields. It deliberately leaves `[DONE]` interpretation to the caller.
 */
export async function* parseSSE(
  body: ReadableStream<Uint8Array>,
  options: SSEParseOptions = {},
): AsyncGenerator<ServerSentEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let dataLines: string[] = [];
  let eventType = '';
  let eventId = '';

  const dispatch = (): ServerSentEvent | undefined => {
    if (dataLines.length === 0) {
      eventType = '';
      eventId = '';
      return undefined;
    }
    const event: ServerSentEvent = {
      event: eventType || 'message',
      id: eventId,
      data: dataLines.join('\n'),
    };
    dataLines = [];
    eventType = '';
    eventId = '';
    return event;
  };

  const consumeLine = function* (line: string): Generator<ServerSentEvent> {
    if (line === '') {
      const event = dispatch();
      if (event) yield event;
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') dataLines.push(value);
    else if (field === 'event') eventType = value;
    else if (field === 'id') eventId = value;
  };

  try {
    for (;;) {
      if (options.signal?.aborted) throw options.signal.reason ?? new DOMException('Aborted', 'AbortError');
      const { done, value } = await readWithIdleTimeout(reader, options.idleTimeoutMs);
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      for (;;) {
        const match = /\r\n|\n|\r/.exec(buffer);
        if (!match || match.index === undefined) break;
        // A trailing CR may be half of a CRLF split across chunks.
        if (match[0] === '\r' && match.index === buffer.length - 1) break;
        const line = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        yield* consumeLine(line);
      }
    }
    buffer += decoder.decode();
    // Flush a final unterminated line, then any pending event.
    if (buffer.length > 0) {
      const trailing = buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
      yield* consumeLine(trailing);
      buffer = '';
    }
    const finalEvent = dispatch();
    if (finalEvent) yield finalEvent;
  } finally {
    reader.releaseLock();
  }
}