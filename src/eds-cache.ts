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

const CDN_HEADERS = {
  akamai: { policy: 'Edge-Control', tags: ['Edge-Cache-Tag'] },
  fastly: { policy: 'Surrogate-Control', tags: ['Surrogate-Key'] },
  cloudflare: { policy: 'CDN-Cache-Control', tags: ['Cache-Tag', 'X-Cache-Tag'] },
  cloudfront: { policy: undefined, tags: ['X-Amz-Meta-Cache-Tag'] },
} as const;

type Cdn = keyof typeof CDN_HEADERS;

export type CacheEnv = {
  ENABLE_EDS_AUTH_CACHE_AND_PUSH_INVALIDATION?: boolean | string;
  EDS_PUSH_INVALIDATION_CDN_TTL_SECONDS?: number | string;
};

type EdsCacheRequest = {
  headers: Record<string, string>;
  cdn: Cdn | undefined;
  token: string | undefined;
  cdnOptIn: boolean;
  pushTtlLimit: number | undefined;
};

function inferCdn(headers: Headers): Cdn | undefined {
  const via = headers.get('Via') ?? '';
  const loop = headers.get('CDN-Loop') ?? '';
  if (/akamai/i.test(via)) return 'akamai';
  if (/varnish/i.test(via) || /fastly$/i.test(loop)) return 'fastly';
  if (/cloudflare/i.test(loop)) return 'cloudflare';
  if (/cloudfront/i.test(via)) return 'cloudfront';
  return undefined;
}

export function getEdsCacheRequest(
  incoming: Headers,
  token: string | undefined,
  env: CacheEnv,
): EdsCacheRequest {
  const explicitCdn = incoming.get('X-BYO-CDN-Type');
  const supportedCdn = explicitCdn === 'akamai' || explicitCdn === 'fastly'
    || explicitCdn === 'cloudflare' || explicitCdn === 'cloudfront';
  const cdn = supportedCdn ? explicitCdn : inferCdn(incoming);
  const host = incoming.get('X-Forwarded-Host');
  const pushRequested = /^(enabled|enable)$/.test(incoming.get('X-Push-Invalidation') ?? '');
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = token;
  if (host) headers['X-Forwarded-Host'] = host;
  if (cdn) headers['X-BYO-CDN-Type'] = cdn;
  let pushTtlLimit: number | undefined;
  if (pushRequested) {
    headers['X-Push-Invalidation'] = 'enabled';
    const value = String(env.EDS_PUSH_INVALIDATION_CDN_TTL_SECONDS ?? '').trim();
    const seconds = Number(value);
    if (/^\d+$/.test(value) && Number.isSafeInteger(seconds)) pushTtlLimit = seconds;
  }
  return {
    headers, cdn, token, cdnOptIn: supportedCdn || pushRequested, pushTtlLimit,
  };
}

function withoutSharedMaxAge(policy: string): string {
  // A quoted directive value can contain commas; don't split those directives.
  const directives = policy.match(/(?:[^",]|"[^"]*")+/g) ?? [];
  const filtered = directives.filter((part) => !/^\s*s-maxage\s*(?:=|$)/i.test(part));
  return filtered.length === directives.length
    ? policy : filtered.map((part) => part.trim()).join(', ');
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
  request: EdsCacheRequest,
): void {
  const {
    cdn, token, cdnOptIn, pushTtlLimit,
  } = request;
  const fields = cdn && CDN_HEADERS[cdn];
  const copy = (name: string): void => {
    const value = upstream.headers.get(name);
    if (value !== null) downstream.set(name, value);
  };
  ['Vary', 'X-Error', 'X-Robots-Tag'].forEach(copy);

  const { status } = upstream;
  // EDS provides its own non-cacheable policy for these error statuses.
  const edsPolicyStatus = status === 200 || status === 404
    || status === 400 || status === 401 || status === 429 || (status >= 500 && status < 600);
  if (token && (!cdnOptIn || !edsPolicyStatus)) {
    downstream.set('Cache-Control', 'private, no-store');
    return;
  }

  if (fields) fields.tags.forEach(copy);
  const edsPolicy = upstream.headers.get('Cache-Control') ?? '';
  const policy = cdn === 'cloudfront'
    ? limitSharedTtl(edsPolicy, /^(\s*s-maxage\s*=\s*)(\d+)(\s*)$/i, pushTtlLimit)
    : withoutSharedMaxAge(edsPolicy);
  downstream.set('Cache-Control', policy || 'no-store');
  // Don't let a CDN override the no-store fallback when EDS sent no browser policy.
  if (policy && fields && fields.policy) {
    const vendorPolicy = upstream.headers.get(fields.policy);
    if (vendorPolicy !== null) {
      const directive = cdn === 'akamai'
        ? /^(\s*max-age\s*=\s*)(\d+)(s?\s*)$/i
        : /^(\s*max-age\s*=\s*)(\d+)(\s*)$/i;
      downstream.set(fields.policy, limitSharedTtl(vendorPolicy, directive, pushTtlLimit));
    }
  }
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
