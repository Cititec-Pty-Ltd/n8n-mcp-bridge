import { logger } from './utils/logger.js';

/** `_meta` key on the answer put in place of one that was too large. */
export const OVERSIZED = 'cititec/oversized';

type Fetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

/** The id of the one JSON-RPC request in a POST body, or undefined (a notification, a batch, not JSON). */
function requestId(init?: RequestInit): string | number | undefined {
  if (init?.method !== 'POST' || typeof init.body !== 'string') return undefined;
  try {
    const id = (JSON.parse(init.body) as { id?: unknown }).id;
    return typeof id === 'string' || typeof id === 'number' ? id : undefined;
  } catch {
    return undefined;
  }
}

/** Where the first and the last SSE event (a blank line) end in b, or 0 and 0 when none does. */
function eventEnds(b: Buffer): { first: number; last: number } {
  const at = (i: number, length: number) => (i < 0 ? [] : [i + length]);
  const firsts = [...at(b.indexOf('\n\n'), 2), ...at(b.indexOf('\r\n\r\n'), 4)];
  const lasts = [...at(b.lastIndexOf('\n\n'), 2), ...at(b.lastIndexOf('\r\n\r\n'), 4)];
  return firsts.length ? { first: Math.min(...firsts), last: Math.max(...lasts) } : { first: 0, last: 0 };
}

/**
 * fetch that never holds more than `maxBytes` of one answer. The SDK reads a whole answer into memory before anyone
 * can look at its size, and a very large one (a workflow run with all its data) ended the process. Past the limit
 * the download is stopped and the request gets a small answer marked with OVERSIZED instead.
 *
 * The replacement is a result, not a JSON-RPC error: the SDK resumes a stream that ended without a result, which
 * would download the same answer again.
 */
export function limitFetch(maxBytes: number, inner: Fetch = fetch): Fetch {
  return async (url, init) => {
    const response = await inner(url, init);
    const id = requestId(init);
    if (id === undefined || !response.body) return response;

    const sse = /^\s*text\/event-stream\b/i.test(response.headers.get('content-type') ?? '');
    const replacement = JSON.stringify({
      jsonrpc: '2.0', id, result: { content: [], isError: true, _meta: { [OVERSIZED]: maxBytes } },
    });
    const reader = response.body.getReader();
    let held: Uint8Array[] = [];
    let heldBytes = 0;
    /** The last 3 bytes held: the end of an event can be split over several chunks. */
    let tail: Buffer = Buffer.alloc(0);

    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            for (const h of held) controller.enqueue(h);
            held = [];
            controller.close();
            return;
          }
          const seen = Buffer.concat([tail, value]);
          const ends = sse ? eventEnds(seen) : { first: 0, last: 0 };
          const end = ends.last - tail.length;
          // What is held belongs to the event that ends first in this chunk; the others start after it.
          if (heldBytes + (end > 0 ? ends.first - tail.length : value.length) > maxBytes) {
            held = [];
            logger.warn('n8n answer over the size limit; download stopped', { maxBytes });
            controller.enqueue(Buffer.from(sse ? `event: message\ndata: ${replacement}\n\n` : replacement));
            controller.close();
            void reader.cancel().catch(() => undefined);
            return;
          }
          if (end > 0) {
            for (const h of held) controller.enqueue(h);
            controller.enqueue(value.subarray(0, end));
            const rest = value.subarray(end);
            held = rest.length ? [rest] : [];
            heldBytes = rest.length;
            tail = Buffer.from(rest.subarray(-3));
            return;
          }
          held.push(value);
          heldBytes += value.length;
          tail = Buffer.from(seen.subarray(-3));
        }
      },
      cancel: (reason) => reader.cancel(reason),
    });
    const headers = new Headers(response.headers);
    // The body is already decoded, and its length may have changed.
    headers.delete('content-length');
    headers.delete('content-encoding');
    return new Response(body, { status: response.status, statusText: response.statusText, headers });
  };
}
