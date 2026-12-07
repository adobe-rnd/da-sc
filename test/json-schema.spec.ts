/*
 * Copyright 2026 Adobe. All rights reserved.
 * This file is licensed to you under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License. You may obtain a copy
 * of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under
 * the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
 * OF ANY KIND, either express or implied. See the License for the specific language
 * governing permissions and limitations under the License.
 */
import { getSharedSchema } from '@adobe/da-sc-sdk';
import {
  afterEach, describe, expect, it, vi,
} from 'vitest';
import { handleJsonSchemaRequest, parseSchemaPath } from '../src/json-schema';

vi.mock('@adobe/da-sc-sdk', async (importOriginal) => {
  const sdk = await importOriginal<typeof import('@adobe/da-sc-sdk')>();
  return { ...sdk, getSharedSchema: vi.fn(sdk.getSharedSchema) };
});

const SCHEMA_ORIGIN = 'https://headless.adobe.net';
const PATHS = [
  '/schemas/shared/image/versions/1.0.0',
  '/schemas/shared/file/versions/1.0.0',
];
const [IMAGE_SCHEMA_PATH] = PATHS;
const UNKNOWN = '/schemas/shared/unknown-schema/versions/1.0.0';

async function run(path: string, init?: RequestInit): Promise<Response> {
  return handleJsonSchemaRequest(new Request(`https://schemas.test${path}`, init));
}

function expectBaseHeaders(response: Response): void {
  expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(response.headers.get('Content-Security-Policy'))
    .toBe("default-src 'none'; frame-ancestors 'none'; sandbox");
  expect(response.headers.has('Access-Control-Allow-Credentials')).toBe(false);
  expect(response.headers.has('Set-Cookie')).toBe(false);
}

describe('shared schemas from the SDK', () => {
  it.each(PATHS.map((path) => [path]))('serves %s with $id equal to its public URL', async (path) => {
    const response = await run(path);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/schema+json');
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expectBaseHeaders(response);
    const body = await response.json() as { $id: unknown };
    expect(body.$id).toBe(`${SCHEMA_ORIGIN}${path}`);
  });
});

const MALFORMED_PATHS = [
  '/schemas',
  '/schemas/',
  '/schemas/shared/',
  `${IMAGE_SCHEMA_PATH}/`,
  IMAGE_SCHEMA_PATH.replace('/versions/', '/Versions/'),
  IMAGE_SCHEMA_PATH.replace('1.0.0', '1%2E0.0'),
  IMAGE_SCHEMA_PATH.replace('/schemas/', '/schemas//'),
  IMAGE_SCHEMA_PATH.replace('/versions/1.0.0', '/v1.0.0.json'),
  IMAGE_SCHEMA_PATH.replace('/versions/', '/'),
  IMAGE_SCHEMA_PATH.replace('1.0.0', 'v1.0.0'),
  IMAGE_SCHEMA_PATH.replace('1.0.0', '1.0'),
  IMAGE_SCHEMA_PATH.replace('1.0.0', '01.0.0'),
  IMAGE_SCHEMA_PATH.replace('/image/', '/image/x/'),
  '/schemas/shared/image/versions%2F1.0.0',
  '/schemas/shared/image%2Ffile/versions/1.0.0',
];

describe('parseSchemaPath', () => {
  it('parses name and version', () => {
    expect(parseSchemaPath(IMAGE_SCHEMA_PATH)).toEqual({ name: 'image', version: '1.0.0' });
  });

  it.each(MALFORMED_PATHS)('rejects %s', (path) => {
    expect(parseSchemaPath(path)).toBeUndefined();
  });
});

describe('handleJsonSchemaRequest', () => {
  it.each(MALFORMED_PATHS.flatMap((path) => [[path, 'GET'], [path, 'POST']]))(
    'returns a no-store 404 for malformed path %s (%s) without an SDK lookup',
    async (path, method) => {
      const lookup = vi.mocked(getSharedSchema);
      lookup.mockClear();
      const response = await run(path, { method });
      expect(response.status).toBe(404);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(response.headers.has('Allow')).toBe(false);
      expectBaseHeaders(response);
      expect(lookup).not.toHaveBeenCalled();
    },
  );

  it.each([
    [UNKNOWN, 'GET'],
    [UNKNOWN, 'POST'],
    [IMAGE_SCHEMA_PATH.replace('1.0.0', '999.0.0'), 'GET'],
  ])('returns a 404 cacheable for 60 s on a lookup miss for %s (%s)', async (path, method) => {
    const response = await run(path, { method });

    expect(response.status).toBe(404);
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=60');
    expect(response.headers.has('Allow')).toBe(false);
    expectBaseHeaders(response);
  });

  it('ignores query strings', async () => {
    const response = await run(`${IMAGE_SCHEMA_PATH}?v=2&ref=other`);
    expect(response.status).toBe(200);
  });

  it.each(['/schemas', UNKNOWN])('answers preflight for %s without a lookup', async (path) => {
    const response = await run(path, { method: 'OPTIONS' });
    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Methods')).toBe('GET, OPTIONS');
    expectBaseHeaders(response);
  });

  it('answers a realistic browser preflight', async () => {
    const response = await run(IMAGE_SCHEMA_PATH, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://app.example',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'authorization',
      },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Methods')).toBe('GET, OPTIONS');
    expect(response.headers.get('Access-Control-Allow-Headers')).toBe('Content-Type, Authorization');
    expect(response.headers.get('Access-Control-Max-Age')).toBe('86400');
    expect(response.headers.has('Cache-Control')).toBe(false);
    expectBaseHeaders(response);
  });

  it.each(['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD'])('returns no-store 405 for %s', async (method) => {
    const response = await run(IMAGE_SCHEMA_PATH, { method });
    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('GET, OPTIONS');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expectBaseHeaders(response);
  });

  const AUTHORIZED_CASES: ReadonlyArray<readonly [string, string, string, number]> = [
    ['200', IMAGE_SCHEMA_PATH, 'GET', 200],
    ['404 lookup miss', UNKNOWN, 'GET', 404],
    ['404 malformed path', '/schemas', 'GET', 404],
    ['405', IMAGE_SCHEMA_PATH, 'POST', 405],
  ];

  it.each(AUTHORIZED_CASES.flatMap(([name, path, method, status]) => ['token x', 'Bearer y', ''].map(
    (authorization) => [name, authorization, path, method, status] as const,
  )))('returns private, no-store for %s when Authorization is "%s"', async (_name, authorization, path, method, status) => {
    const response = await run(path, { method, headers: { Authorization: authorization } });
    expect(response.status).toBe(status);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expectBaseHeaders(response);
  });
});

describe('schema failure logging', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('warns once on a schema lookup miss without logging credentials or the query', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await run(`${UNKNOWN}?secret=query-value`, {
      headers: { Authorization: 'Bearer token-value' },
    });

    expect(response.status).toBe(404);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(warnSpy.mock.calls).toEqual([[{
      status: 404, event: 'schema_not_found', name: 'unknown-schema', version: '1.0.0',
    }]]);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it.each([
    [undefined, 'no-store'],
    ['Bearer token-value', 'private, no-store'],
  ])('logs a lookup exception and returns a sanitized 500 (Authorization: %s)', async (auth, cacheControl) => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(getSharedSchema).mockImplementationOnce(() => {
      throw new Error('private SDK details');
    });

    const response = await run(`${IMAGE_SCHEMA_PATH}?secret=query-value`, {
      headers: auth === undefined ? {} : { Authorization: auth },
    });

    expect(response.status).toBe(500);
    expect(response.headers.get('Cache-Control')).toBe(cacheControl);
    expectBaseHeaders(response);
    expect(await response.text()).toBe('Internal Server Error');
    expect(errorSpy.mock.calls).toEqual([[{
      status: 500,
      event: 'schema_error',
      method: 'GET',
      path: IMAGE_SCHEMA_PATH,
      error: 'private SDK details',
    }]]);
  });

  it('logs a serialization exception and returns a sanitized 500', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const lookup = getSharedSchema({ name: 'image', version: '1.0.0' });
    if ('error' in lookup) throw new Error('Expected the bundled image schema');
    const schema = {
      ...lookup.schema,
      toJSON() {
        throw new Error('private serialization details');
      },
    };
    vi.mocked(getSharedSchema).mockReturnValueOnce({ ...lookup, schema });

    const response = await run(IMAGE_SCHEMA_PATH);

    expect(response.status).toBe(500);
    expect(await response.text()).toBe('Internal Server Error');
    expect(errorSpy.mock.calls).toEqual([[{
      status: 500,
      event: 'schema_error',
      method: 'GET',
      path: IMAGE_SCHEMA_PATH,
      error: 'private serialization details',
    }]]);
  });

  it.each([
    ['/schemas', 'GET', 404],
    [IMAGE_SCHEMA_PATH.replace('1.0.0', 'v1.0.0'), 'GET', 404],
    [IMAGE_SCHEMA_PATH, 'POST', 405],
    [UNKNOWN, 'OPTIONS', 204],
    [IMAGE_SCHEMA_PATH, 'GET', 200],
  ])('does not log %s %s (status %i)', async (path, method, status) => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await run(path, { method });

    expect(response.status).toBe(status);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
