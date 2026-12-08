/*
 * Copyright 2025 Adobe. All rights reserved.
 * This file is licensed to you under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License. You may obtain a copy
 * of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under
 * the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
 * OF ANY KIND, either express or implied. See the License for the specific language
 * governing permissions and limitations under the License.
 */
import { convertHtmlToJson } from '@adobe/da-sc-sdk';
import { getContentRoute, getCtx, type ContentRoute } from './context.js';
import {
  copyEdsCacheHeaders, getEdsCacheRequest, mapEdsLocation, type CacheEnv, type EdsCacheRequest,
} from './eds-cache.js';
import {
  CORS_ALLOW_HEADERS, CORS_ALLOW_METHODS, NO_STORE, PRIVATE_NO_STORE,
} from './http-policy.js';
import { getJsonEtag, matchesJsonEtag } from './json-etag.js';

/**
 * Returns `Authorization` only for the `token` scheme (`Authorization: token <secret>`).
 * Other schemes (e.g. `Bearer`, `Basic`) are not supported and yield `undefined`.
 */
function getAuthorizationToken(request: Request): string | undefined {
  const auth = request.headers.get('Authorization');
  return auth && /^token\s+/i.test(auth.trimStart()) ? auth.trim() : undefined;
}

/**
 * Legacy Cache-Control when EDS caching is disabled or out of scope. EDS's value is forwarded only
 * for `200` and `404`; token requests are never cacheable by shared caches.
 */
function getLegacyCacheControl(edsResponse: Response, tokenAuth: string | undefined): string {
  if (tokenAuth) {
    return PRIVATE_NO_STORE;
  }
  if (edsResponse.status === 200 || edsResponse.status === 404) {
    return edsResponse.headers.get('Cache-Control') ?? NO_STORE;
  }
  return NO_STORE;
}

const MAX_LOGGED_BODY_LENGTH = 200;
const JSON_CONTENT_TYPE = 'application/json; charset=utf-8';
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

type EdsRequest = EdsCacheRequest & { route: ContentRoute };

function isRedirect(status: number): boolean {
  return status >= 300 && status < 400 && status !== 304;
}

function getRedirectLocation(edsResponse: Response): string | undefined {
  if (!isRedirect(edsResponse.status)) {
    return undefined;
  }
  return edsResponse.headers.get('Location') ?? undefined;
}

function setExposedHeaders(headers: Headers, extra: string[] = []): void {
  headers.set('Access-Control-Expose-Headers', ['Cache-Control', ...extra].join(', '));
}

function getFetchInit(
  edsRequest: EdsRequest | undefined,
  tokenAuth: string | undefined,
): RequestInit {
  const init: RequestInit = { cf: { scrapeShield: false } };
  if (edsRequest) {
    init.redirect = 'manual';
    init.headers = edsRequest.headers;
  } else if (tokenAuth) {
    init.headers = { Authorization: tokenAuth };
  }
  return init;
}

/**
 * Emits a structured log entry for Workers Logs. 5xx are logged as errors, everything else as
 * warnings, so expected client errors (e.g. 404) don't surface as failures in Workers Issues.
 * Never pass secrets (e.g. the Authorization token) in `details`.
 */
function logFailure(status: number, details: Record<string, unknown>): void {
  const entry = { status, ...details };
  if (status >= 500) {
    console.error(entry);
  } else {
    console.warn(entry);
  }
}

/** Relays an EDS redirect or null-body status (`204`, `205`, `304`) without a body. */
async function getBodylessResponse(
  edsResponse: Response,
  responseHeaders: Headers,
  edsContentUrl: string,
  requestUrl: URL,
  route: ContentRoute,
): Promise<Response> {
  const { status } = edsResponse;
  setExposedHeaders(responseHeaders, ['X-Error']);
  const location = getRedirectLocation(edsResponse);
  if (location) {
    responseHeaders.set('Location', mapEdsLocation(location, edsContentUrl, requestUrl, route, status));
  }
  await edsResponse.body?.cancel();
  return new Response(null, { status, headers: responseHeaders });
}

async function getEdsErrorResponse(
  edsResponse: Response,
  responseHeaders: Headers,
  edsContentUrl: string,
  tokenAuth: string | undefined,
): Promise<Response> {
  const { status } = edsResponse;
  const xError = edsResponse.headers.get('X-Error');
  const upstreamText = await edsResponse.text();
  const returnedError = status === 404 ? '404 Not Found' : upstreamText;
  logFailure(status, {
    event: 'eds_error',
    edsUrl: edsContentUrl,
    xError,
    authenticated: Boolean(tokenAuth),
    ...(status === 404 ? {} : { body: upstreamText.slice(0, MAX_LOGGED_BODY_LENGTH) }),
  });
  setExposedHeaders(responseHeaders, ['X-Error']);
  if (xError) {
    responseHeaders.set('X-Error', xError);
  }
  return new Response(JSON.stringify({ error: returnedError }), {
    status,
    headers: responseHeaders,
  });
}

/** Returns the JSON with a strong `ETag`, or `304` when `If-None-Match` matches it. */
async function getEtagResponse(
  request: Request,
  json: string,
  responseHeaders: Headers,
): Promise<Response> {
  const bytes = new TextEncoder().encode(json);
  const etag = await getJsonEtag(bytes);
  responseHeaders.set('ETag', etag);
  setExposedHeaders(responseHeaders, ['ETag']);
  if (matchesJsonEtag(request.headers.get('If-None-Match'), etag)) {
    responseHeaders.delete('Content-Type');
    return new Response(null, { status: 304, headers: responseHeaders });
  }
  return new Response(bytes, { status: 200, headers: responseHeaders });
}

export async function handleContentRequest(request: Request, env: CacheEnv): Promise<Response> {
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': CORS_ALLOW_METHODS,
    'Access-Control-Allow-Headers': CORS_ALLOW_HEADERS,
  };
  const tokenAuth = getAuthorizationToken(request);
  const ownErrorCacheControl = tokenAuth ? PRIVATE_NO_STORE : NO_STORE;
  const edsCachingFlag = env.ENABLE_EDS_AUTH_CACHE_AND_PUSH_INVALIDATION;
  // Wrangler vars can be booleans; dashboard text vars can be strings.
  const useEdsCaching = edsCachingFlag === true || edsCachingFlag === 'true';
  try {
    const requestUrl = new URL(request.url);
    if (requestUrl.pathname === '/favicon.ico') {
      return new Response('', { status: 404 });
    }
    const contentRoute = useEdsCaching ? getContentRoute(requestUrl.pathname) : undefined;
    if (contentRoute) {
      corsHeaders['Access-Control-Allow-Headers'] += ', If-None-Match';
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: corsHeaders,
      });
    }

    if (request.method !== 'GET') {
      return new Response(JSON.stringify({ error: 'Method Not Allowed' }), {
        status: 405,
        headers: {
          ...corsHeaders,
          'Content-Type': JSON_CONTENT_TYPE,
          'Cache-Control': ownErrorCacheControl,
        },
      });
    }
    const ctx = getCtx(request.url, contentRoute);
    const edsContentUrl = `${ctx.edsDomainUrl}/${ctx.contentPath}`;
    const edsRequest: EdsRequest | undefined = contentRoute
      ? { route: contentRoute, ...getEdsCacheRequest(request.headers, tokenAuth, env) }
      : undefined;
    let edsResponse: Response;
    try {
      edsResponse = await fetch(edsContentUrl, getFetchInit(edsRequest, tokenAuth));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logFailure(502, { event: 'fetch_error', edsUrl: edsContentUrl, error: message });
      const headers = new Headers({
        ...corsHeaders,
        'Content-Type': JSON_CONTENT_TYPE,
        'Cache-Control': ownErrorCacheControl,
      });
      setExposedHeaders(headers);
      return new Response(JSON.stringify({ error: message }), { status: 502, headers });
    }
    const responseHeaders = new Headers(corsHeaders);
    const { status } = edsResponse;
    if (edsRequest) {
      copyEdsCacheHeaders(edsResponse, responseHeaders, edsRequest.pushTtlLimit);
      if (isRedirect(status) || NULL_BODY_STATUSES.has(status)) {
        return getBodylessResponse(
          edsResponse,
          responseHeaders,
          edsContentUrl,
          requestUrl,
          edsRequest.route,
        );
      }
    } else {
      responseHeaders.set('Cache-Control', getLegacyCacheControl(edsResponse, tokenAuth));
    }
    responseHeaders.set('Content-Type', JSON_CONTENT_TYPE);
    if (!edsResponse.ok) {
      return getEdsErrorResponse(edsResponse, responseHeaders, edsContentUrl, tokenAuth);
    }

    const html = await edsResponse.text();
    const conversion = convertHtmlToJson({ html });
    if ('error' in conversion) {
      logFailure(500, { event: 'conversion_error', edsUrl: edsContentUrl, error: conversion.error });
      return new Response(`Failed to convert EDS HTML: ${conversion.error}`, {
        status: 500,
        headers: {
          ...corsHeaders,
          'Cache-Control': ownErrorCacheControl,
        },
      });
    }
    const json = JSON.stringify(conversion.json, null, 2);
    if (edsRequest && status === 200) {
      return getEtagResponse(request, json, responseHeaders);
    }
    setExposedHeaders(responseHeaders);
    return new Response(json, { status: edsRequest ? status : 200, headers: responseHeaders });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logFailure(500, { event: 'unhandled_error', path: new URL(request.url).pathname, error: message });
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Content-Type': JSON_CONTENT_TYPE,
        'Cache-Control': ownErrorCacheControl,
      },
    });
  }
}
