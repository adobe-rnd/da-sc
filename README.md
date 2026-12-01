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

- `ENABLE_EDS_AUTH_CACHE_AND_PUSH_INVALIDATION=true` enables the new EDS delivery behavior on recognized content routes: CDN headers, push-invalidation forwarding when requested, token caching according to EDS policy, JSON ETags, and redirect mapping. `false` or unset restores the previous behavior, including legacy path parsing and redirect following. Token requests revert to `private, no-store`.
- `EDS_PUSH_INVALIDATION_CDN_TTL_SECONDS` optionally caps the CDN TTL when push invalidation is requested and the rollout flag is enabled. For example, `900` caps the two-day TTL at 15 minutes. A shorter EDS TTL stays shorter, and `0` reduces the CDN directive to zero. Leave the variable unset to use EDS's TTL; invalid values are ignored. Browser cache directives and requests without push invalidation are unaffected.

Set these variables for the target Worker environment. If you change them in the dashboard, also update the deployment configuration if the values should survive the next Wrangler deployment. Changing either variable affects future responses; it does not purge responses already stored by a downstream CDN.

## Dedicated Worker for the CDN smoke test

This is a temporary setup for testing the caching changes on this branch. Remove it before merging into `main` (see the checklist below).

Use `da-sc-cdn-test` as the upstream for the [cdn-test front Worker](https://github.com/stefangrimm/cdn-test) when you need a stable build. The branch CI workflow still deploys only to `da-sc-ci`; it does not deploy to `da-sc-cdn-test`.

1. Check out the commit you want to test in this repository. Install dependencies with `npm ci` and sign in with `npx wrangler login`. Use an account you are authorized to deploy to. If you have multiple accounts, set `CLOUDFLARE_ACCOUNT_ID` to the intended account ID before deploying.
2. Run `npm run deploy:cdn-test -- --dry-run` to check the build and target environment. Then run `npm run deploy:cdn-test` to create or update `da-sc-cdn-test`. Copy its HTTPS `workers.dev` URL from Wrangler's output or the Worker overview. Only rerun this command when you intend to change the build under test.
3. Deploy the front Worker in the same Cloudflare account with its `DA_SC` service binding pointing to `da-sc-cdn-test`. Set `FIXTURE_PATH`, `MISSING_PATH`, and `TEST_PASSWORD` on the front Worker. For the harness's direct upstream checks, use the HTTPS origin from step 2 as `DA_SC_ORIGIN` in your local shell. Run the smoke tests against the front Worker with cold cache entries so earlier results from `da-sc-ci` cannot mask the upstream change.

The dedicated environment leaves token-authenticated caching and `X-Push-Invalidation` forwarding off. The smoke test uses a public fixture, so neither is required. Treat authenticated caching and real push invalidation as a separate test setup; don't enable them on this public upstream as part of the smoke test.

### Before merging into `main`

1. In `wrangler.toml`, remove the entire `[env.cdn-test]` and `[env.cdn-test.vars]` blocks and their comment. Set `ENABLE_EDS_AUTH_CACHE_AND_PUSH_INVALIDATION` back to `false` under `[env.ci.vars]`; the CI opt-in was for branch testing. Keep the existing CI and production environments and the default-off rollout flag.
2. In `package.json`, remove the `deploy:cdn-test` script. Remove this dedicated-Worker section, including this checklist, from `README.md` in the same cleanup commit. Keep the caching implementation and its regression tests.
3. Check that the PR diff no longer references `da-sc-cdn-test` or `deploy:cdn-test`. Run `npm test`, `npm run lint`, and `npx tsc --noEmit` after the cleanup.

The repository cleanup does not delete the deployed Worker. When the sandbox is no longer needed, remove or repoint the front Worker's `DA_SC` binding before retiring `da-sc-cdn-test` in the test Cloudflare account.
