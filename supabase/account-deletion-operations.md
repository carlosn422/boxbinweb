# Account deletion

`boxbin-delete-account` verifies the user's JWT, requires an authentication event
within 10 minutes and explicit confirmation, and resolves identity on the server.
`account_delete` is service-only. It commits Auth removal, inventory, AI history,
usage, balances, payment references, sharing and a durable cleanup outbox together.
A PostgreSQL error rolls back **all** those changes. Unknown restrictive foreign
keys also fail closed. No external DELETE runs before the transaction commits.

Storage, Stripe and Apple are separate systems and cannot participate in a
PostgreSQL rollback. After commit the account is gone; external cleanup is
asynchronous, leased, idempotent and retried with backoff (up to hourly, no silent
abandonment). The UI says `cleanup_pending` until all tasks finish. Keep the opaque
receipt to check status without an account. Do not promise a distributed rollback.

## Deployment

### Authentication at the Edge handler

`verify_jwt=false` is intentional for this mixed endpoint, **not anonymous
authorization to delete**. `operation=delete` requires a Bearer token verified
by `db.auth.getUser(token)`, a recent signed AMR and explicit confirmation; the
actor is taken solely from the verified result. PostgreSQL refuses direct
anonymous/authenticated calls to the deletion RPC. `operation=work` accepts
only the dedicated random server secret from Vault. `operation=status` is
read-only and needs the 122-bit random UUID receipt; it exposes only state.
No inventory, user identifiers or cleanup payloads are returned by status.

Gateway JWT cannot be required for status after Auth removal or for the dedicated
cron credential. The tests exercise missing/forged JWTs, arbitrary actor input,
forged worker secrets and direct unauthorized RPC calls. Stripe's existing
webhook already has `verify_jwt=false` and verifies `Stripe-Signature`; this
deployment preserves its authentication mechanism instead of weakening it.

1. Apply `202612090002_account_deletion.sql` and
   `202612090003_account_deletion_legacy_media.sql` after backing up the existing schema.
2. Set server secrets: `ACCOUNT_DELETION_WORKER_SECRET` (random),
   `ACCOUNT_DELETION_ENCRYPTION_KEY` (base64 32 random bytes),
   `APPLE_SIGN_IN_PRIVATE_KEY` (P8), `APPLE_SIGN_IN_KEY_ID`,
   `APPLE_SIGN_IN_TEAM_ID`, `APPLE_SIGN_IN_IOS_CLIENT_ID`,
   `APPLE_SIGN_IN_WEB_CLIENT_ID`. Existing `STRIPE_SECRET_KEY`/`APIKEY` is reused.
3. Deploy `boxbin-delete-account` and `boxbin-billing-webhook` (both verify their
   own authentication). Put the worker secret in Supabase Vault under
   `account_deletion_worker_secret`; apply `account-deletion-cron.sql`.
4. Verify cron is active and the function rejects anonymous deletion and worker
   requests. Use an isolated disposable account for end-to-end tests, never a
   customer or the Apple Review account. Deploy the web and build the mobile app.

Apple authorization codes are exchanged before committing, checked against the
linked Apple subject and audience, and encrypted with AES-GCM before persistence.
Revocation happens after commit. Only the requesting person's authorization is
revoked; Sign in with Apple stays enabled. Never log credentials or task payloads.

## Monitoring / retries

Read only `kind, attempts, next_attempt_at, last_error` from
`account_deletion_tasks` when diagnosing failures. An old pending task is a cleanup
incident: repair provider credentials/availability, then set `next_attempt_at=now()`
for that task. Never delete the task to make the UI say completed. Successful
cleanup removes the payload, including encrypted Apple tokens and storage paths.
Keep the encryption key until every Apple task using it finishes; rotation needs
re-encryption of pending tasks.

Stripe customer deletion cancels subscriptions and removes saved card details;
processor payment history is retained. App Store purchases, if any exist, are
managed with Apple and cannot be canceled through Stripe. Existing imported
`orders` and `emails` are not joined by an unverified email address: they are
legacy order/delivery records, not authoritative account ownership. Retention of
those records and database backups needs an explicit operational retention policy.

Storage cleanup covers Auth-owned objects, the canonical owner/UUID folders and
legacy objects associated with inventory when the migration runs. Files from
known video-processing jobs (including sibling frames) are mapped too. Legacy
files shared with another owner are preserved. Unreferenced imported files without
ownership cannot safely be assigned to an account; audit those separately rather
than deleting other people's files. New uploads must keep owner-prefixed paths.

The minimal actor/owner tombstone is retained to deny stale JWT access, stop late
processing jobs from recreating data and acknowledge late Stripe webhooks. It does
not contain email, profile details, inventory, messages or credentials.
