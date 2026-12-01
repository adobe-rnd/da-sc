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

## Dedicated Worker for the CDN smoke test

Use `da-sc-cdn-test` as the upstream for the [cdn-test front Worker](https://github.com/stefangrimm/cdn-test) when you need a stable build. The branch CI workflow still deploys only to `da-sc-ci`; it does not deploy to `da-sc-cdn-test`.

1. Check out the commit you want to test in this repository. Install dependencies with `npm ci` and sign in with `npx wrangler login`. Use an account you are authorized to deploy to. If you have multiple accounts, set `CLOUDFLARE_ACCOUNT_ID` to the intended account ID before deploying.
2. Run `npm run deploy:cdn-test -- --dry-run` to check the build and target environment. Then run `npm run deploy:cdn-test` to create or update `da-sc-cdn-test`. Copy its HTTPS `workers.dev` URL from Wrangler's output or the Worker overview. Only rerun this command when you intend to change the build under test.
3. Deploy the front Worker in the same Cloudflare account with its `DA_SC` service binding pointing to `da-sc-cdn-test`. Set `FIXTURE_PATH`, `MISSING_PATH`, and `TEST_PASSWORD` on the front Worker. For the harness's direct upstream checks, use the HTTPS origin from step 2 as `DA_SC_ORIGIN` in your local shell. Run the smoke tests against the front Worker with cold cache entries so earlier results from `da-sc-ci` cannot mask the upstream change.

The dedicated environment leaves token-authenticated caching and `X-Push-Invalidation` forwarding off. The smoke test uses a public fixture, so neither is required. Treat authenticated caching and real push invalidation as a separate test setup; don't enable them on this public upstream as part of the smoke test.
