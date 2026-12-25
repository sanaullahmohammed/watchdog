import {
  createServer,
  type IncomingHttpHeaders,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A stand-in for the model provider's HTTP API on 127.0.0.1. It keeps each
 * request and answers as the test tells it, down to hanging up.
 */

export interface StubRequest {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

export type StubAnswer = (response: ServerResponse) => void;

export interface LlmStub {
  origin: string;
  /** Every request received whole, in order. */
  requests: StubRequest[];
  /** What the next requests are answered with. */
  answer: StubAnswer;
  close(): Promise<void>;
}

/** A 200 with a chat completion, as Azure AI Foundry writes one. */
export function completion(
  content: unknown,
  {
    finishReason = 'stop',
    headers = {},
    message = {},
    usage = { prompt_tokens: 11, completion_tokens: 22 },
  }: {
    /** `null` leaves the field out. */
    finishReason?: unknown;
    headers?: Record<string, string>;
    message?: Record<string, unknown>;
    usage?: unknown;
  } = {},
): StubAnswer {
  return json(
    200,
    {
      choices: [
        {
          ...(finishReason === null ? {} : { finish_reason: finishReason }),
          message: { role: 'assistant', content, ...message },
        },
      ],
      usage,
    },
    headers,
  );
}

export function json(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): StubAnswer {
  return (response) => {
    response
      .writeHead(status, {
        'content-type': 'application/json',
        'apim-request-id': 'request-1',
        ...headers,
      })
      .end(typeof body === 'string' ? body : JSON.stringify(body));
  };
}

export async function startLlmStub(): Promise<LlmStub> {
  const requests: StubRequest[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      requests.push({
        method: request.method ?? '',
        path: request.url ?? '',
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      stub.answer(response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  const stub: LlmStub = {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    answer: json(500, {}),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
  return stub;
}
