# Private staging

The deployed Phase 7.7 Worker uses the authenticated workers.dev hostname with previews disabled. Its Durable Object journal is closed as complete. The guard rejects new upstream attempts before reservation, including after cache expiry and UTC resets. Never clear that journal, change its object name or restore an unrestricted staging version. Only the existing staging password belongs in the browser.

Use the existing private site for a device review of the deployed layout. Old snapshots can expire and leave a temporary unavailable notice. The local production CSS correction is absent until separately published. Do not deploy a new staging version for this review.

The isolated build command is node .cloudflare/build-assets.cjs --staging --sportapi. The production and staging entry points share only the allowlisted HTTPS transport and data components. Staging strips advertising and analytics. Neither the phase guard nor its report endpoint ships in production.

Follow SPORTAPI_RELEASE.md for transfer and rollback. Never allow two Workers or tools to consume the same key independently.
