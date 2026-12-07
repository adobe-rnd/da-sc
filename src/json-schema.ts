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
  CORS_ALLOW_HEADERS, CORS_ALLOW_METHODS, NO_STORE, PRIVATE_NO_STORE,
} from './http-policy.js';

const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const NOT_FOUND_CACHE_CONTROL = 'public, max-age=60';
/** The methods that the schema resource supports, for the `Allow` header. */
const SCHEMA_ALLOW_METHODS = 'GET, OPTIONS';
const SCHEMA_NAME_PATTERN = '[a-z][a-z0-9]*(?:-[a-z0-9]+)*';
const SEMVER_NUMBER_PATTERN = '(?:0|[1-9][0-9]*)';
const SEMVER_PATTERN = `${SEMVER_NUMBER_PATTERN}\\.${SEMVER_NUMBER_PATTERN}\\.${SEMVER_NUMBER_PATTERN}`;
const SCHEMA_PATH = new RegExp(`^/schemas/shared/(${SCHEMA_NAME_PATTERN})/versions/(${SEMVER_PATTERN})$`);

type SchemaId = { name: string; version: string };

const BASE_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
};

/** Returns true for the reserved `/schemas` namespace (exact or `/schemas/` prefix). */
export function isJsonSchemaPath(pathname: string): boolean {
  return pathname === '/schemas' || pathname.startsWith('/schemas/');
}

/**
 * Gets the name and the version of a shared schema from a request path.
 * @returns The schema ID, or `undefined` for a path that is not a shared schema path.
 */
export function parseSchemaPath(pathname: string): SchemaId | undefined {
  const match = SCHEMA_PATH.exec(pathname);
  if (!match) {
    return undefined;
  }
  const [, name, version] = match;
  return { name, version };
}

function textResponse(status: number, body: string, headers: Record<string, string>): Response {
  return new Response(body, {
    status,
    headers: { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', ...headers },
  });
}

function getSchemaResponse(request: Request): Response {
  // Like the content handler, answer every preflight without a lookup.
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...BASE_HEADERS,
        'Access-Control-Allow-Methods': CORS_ALLOW_METHODS,
        'Access-Control-Allow-Headers': CORS_ALLOW_HEADERS,
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  const schemaId = parseSchemaPath(new URL(request.url).pathname);
  if (!schemaId) {
    return textResponse(404, 'Not Found', { 'Cache-Control': NO_STORE });
  }

  const lookup = getSharedSchema(schemaId);
  if ('error' in lookup) {
    console.warn({
      status: 404, event: 'schema_not_found', ...schemaId,
    });
    return textResponse(404, 'Not Found', { 'Cache-Control': NOT_FOUND_CACHE_CONTROL });
  }

  if (request.method !== 'GET') {
    return textResponse(405, 'Method Not Allowed', {
      Allow: SCHEMA_ALLOW_METHODS,
      'Cache-Control': NO_STORE,
    });
  }

  return new Response(JSON.stringify(lookup.schema, null, 2), {
    headers: {
      ...BASE_HEADERS,
      'Content-Type': 'application/schema+json',
      'Cache-Control': IMMUTABLE_CACHE_CONTROL,
    },
  });
}

/**
 * Serves the shared JSON Schemas bundled in `@adobe/da-sc-sdk`. Responses to
 * requests with an `Authorization` header are never cacheable (RFC §7).
 */
export async function handleJsonSchemaRequest(request: Request): Promise<Response> {
  let response: Response;
  try {
    response = getSchemaResponse(request);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error({
      status: 500,
      event: 'schema_error',
      method: request.method,
      path: new URL(request.url).pathname,
      error: message,
    });
    response = textResponse(500, 'Internal Server Error', { 'Cache-Control': NO_STORE });
  }
  if (request.headers.has('Authorization')) {
    response.headers.set('Cache-Control', PRIVATE_NO_STORE);
  }
  return response;
}
