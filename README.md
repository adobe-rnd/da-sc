# da-sc

A Cloudflare Worker that fetches Edge Delivery Services (EDS) HTML and converts it to structured JSON.

The conversion is handled by `@adobe/da-sc-sdk` (`convertHtmlToJson`), while this service focuses on request routing and EDS fetching.

## Request format

```
/{tier}/{org}/{site}/{path}
```

- `tier`: `preview`, `review` or `live`
- `org`: organization name
- `site`: site name
- `path`: content path on the EDS domain

## Shared JSON Schemas

The Worker also serves the shared JSON Schemas bundled in `@adobe/da-sc-sdk`:

```
/schemas/shared/{name}/versions/{major}.{minor}.{patch}
```

Each schema is served at the path of its `$id` (`https://headless.adobe.net/schemas/shared/...`),
looked up by name and version with the SDK's `getSharedSchema`. No external service is called.

| Request | Status | `Cache-Control` |
| --- | --- | --- |
| `GET` on a known schema path | `200`, `application/schema+json` | `public, max-age=31536000, immutable` |
| `OPTIONS` on any `/schemas` path | `204` (CORS preflight) | none |
| Malformed schema path, except `OPTIONS` | `404` | `no-store` |
| Well-formed schema path with no matching name/version, except `OPTIONS` | `404` | `public, max-age=60` |
| Other methods on a known schema path | `405` | `no-store` |

- Every response allows any origin (CORS) and carries `X-Content-Type-Options: nosniff` and a
  restrictive `Content-Security-Policy`.
- Responses to requests with an `Authorization` header are marked `private, no-store`.

### Adding a schema version

Schemas are defined and versioned in `@adobe/da-sc-sdk`. Published versions are immutable:
the SDK only adds versions and never changes or removes them. To publish a new version, release
the SDK and update the dependency in this repository.

## Commands

- `npm run dev` - start local development server
- `npm run build` - build worker assets
- `npm run test` - run tests

## EDS caching rollout

- `ENABLE_EDS_AUTH_CACHE_AND_PUSH_INVALIDATION=true` enables the new EDS delivery behavior on recognized content routes: CDN headers, push-invalidation forwarding when requested, JSON ETags, and redirect mapping. The Worker forwards `X-BYO-CDN-Type`, `X-Forwarded-Host`, `Via`, and `CDN-Loop` when present. EDS selects the cache policy and purge tags for both anonymous and token-authenticated requests, regardless of status or CDN hints. `false` or unset restores the previous behavior, including legacy path parsing, redirect following, and `private, no-store` for token requests.
- `EDS_PUSH_INVALIDATION_CDN_TTL_SECONDS` optionally caps the CDN TTL when push invalidation is requested and the rollout flag is enabled. For example, `900` caps the two-day TTL at 15 minutes. A shorter EDS TTL stays shorter, and `0` reduces the CDN directive to zero. Leave the variable unset to use EDS's TTL; invalid values are ignored. Browser cache directives and requests without push invalidation are unaffected.

Set these variables for the target Worker environment. If you change them in the dashboard, also update the deployment configuration if the values should survive the next Wrangler deployment. Changing either variable affects future responses; it does not purge responses already stored by a downstream CDN.
