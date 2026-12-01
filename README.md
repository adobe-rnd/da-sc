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

## Commands

- `npm run dev` - start local development server
- `npm run build` - build worker assets
- `npm run test` - run tests

## EDS caching rollout

- `ENABLE_EDS_AUTH_CACHE_AND_PUSH_INVALIDATION=true` enables the new EDS delivery behavior on recognized content routes: CDN headers, push-invalidation forwarding when requested, JSON ETags, and redirect mapping. Eligible token responses use EDS cache policy only when the request sends a supported `X-BYO-CDN-Type` or `X-Push-Invalidation: enabled` (also accepts `enable`). Inferred CDN type alone does not count as opt-in. Token responses without opt-in use `private, no-store` and omit CDN cache directives and purge tags. `false` or unset restores the previous behavior, including legacy path parsing and redirect following.
- `EDS_PUSH_INVALIDATION_CDN_TTL_SECONDS` optionally caps the CDN TTL when push invalidation is requested and the rollout flag is enabled. For example, `900` caps the two-day TTL at 15 minutes. A shorter EDS TTL stays shorter, and `0` reduces the CDN directive to zero. Leave the variable unset to use EDS's TTL; invalid values are ignored. Browser cache directives and requests without push invalidation are unaffected.

Set these variables for the target Worker environment. If you change them in the dashboard, also update the deployment configuration if the values should survive the next Wrangler deployment. Changing either variable affects future responses; it does not purge responses already stored by a downstream CDN.
