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

import type { ContentRoute } from './context.js';

const CACHE_TTL_DIRECTIVES = {
  'Cache-Control': /^(\s*s-maxage\s*=\s*)(\d+)(\s*)$/i,
  'CDN-Cache-Control': /^(\s*max-age\s*=\s*)(\d+)(\s*)$/i,
  'Edge-Control': /^(\s*max-age\s*=\s*)(\d+)(s?\s*)$/i,
  'Surrogate-Control': /^(\s*max-age\s*=\s*)(\d+)(\s*)$/i,
};

const CACHE_TAG_HEADERS = [
  'Cache-Tag', 'X-Cache-Tag', 'Edge-Cache-Tag', 'Surrogate-Key', 'X-Amz-Meta-Cache-Tag',
];

export type CacheEnv = {
  ENABLE_EDS_AUTH_CACHE_AND_PUSH_INVALIDATION?: boolean | string;
  EDS_PUSH_INVALIDATION_CDN_TTL_SECONDS?: number | string;
};

export type EdsCacheRequest = {
  headers: Record<string, string>;
  pushTtlLimit: number | undefined;
};

export function getEdsCacheRequest(
  incoming: Headers,
  token: string | undefined,
  env: CacheEnv,
): EdsCacheRequest {
  const pushRequested = /^(enabled|enable)$/.test(incoming.get('X-Push-Invalidation') ?? '');
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = token;
  ['X-Forwarded-Host', 'X-BYO-CDN-Type', 'Via', 'CDN-Loop'].forEach((name) => {
    const value = incoming.get(name);
    if (value) headers[name] = value;
  });
  let pushTtlLimit: number | undefined;
  if (pushRequested) {
    headers['X-Push-Invalidation'] = 'enabled';
    const value = String(env.EDS_PUSH_INVALIDATION_CDN_TTL_SECONDS ?? '').trim();
    const seconds = Number(value);
    if (/^\d+$/.test(value) && Number.isSafeInteger(seconds)) pushTtlLimit = seconds;
  }
  return { headers, pushTtlLimit };
}

function limitSharedTtl(policy: string, directive: RegExp, limit: number | undefined): string {
  if (limit === undefined) return policy;
  // Match whole directives so text inside quoted values is not rewritten.
  return policy.replace(/(?:[^",]|"[^"]*")+/g, (part) => part.replace(
    directive,
    (original: string, prefix: string, seconds: string, suffix: string): string => (
      Number(seconds) > limit ? `${prefix}${limit}${suffix}` : original
    ),
  ));
}

export function copyEdsCacheHeaders(
  upstream: Response,
  downstream: Headers,
  pushTtlLimit: number | undefined,
): void {
  const copy = (name: string): void => {
    const value = upstream.headers.get(name);
    if (value !== null) downstream.set(name, value);
  };
  ['Vary', 'X-Error', 'X-Robots-Tag'].forEach(copy);

  CACHE_TAG_HEADERS.forEach(copy);
  Object.entries(CACHE_TTL_DIRECTIVES).forEach(([name, directive]) => {
    const policy = upstream.headers.get(name);
    if (policy !== null) downstream.set(name, limitSharedTtl(policy, directive, pushTtlLimit));
  });
}

export function mapEdsLocation(
  location: string,
  edsUrl: string,
  requestUrl: URL,
  route: ContentRoute,
  status: number,
): string {
  let destination: URL;
  try {
    destination = new URL(location, edsUrl);
  } catch {
    return location;
  }
  if (destination.origin !== new URL(edsUrl).origin) return location;
  const {
    tier, org, site, suffix,
  } = route;
  const search = destination.search || (status === 301 ? requestUrl.search : '');
  const { pathname } = destination;
  const pathSuffix = pathname.endsWith('/') ? '' : suffix;
  return `/${tier}/${org}/${site}${pathname}${pathSuffix}${search}${destination.hash}`;
}
