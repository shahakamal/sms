# Security Summary

**Reviewed Files**: 14
**Issues Resolved**: 4

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Outbound Request Safety (Webhook Host & Redirects) | `src/server/security.ts` | 179–231 | Webhook validation only checked literal IP strings and allowed automatic HTTP redirects, so a custom domain resolving to an internal IP or returning a redirect could reach private network targets. | High | Fixed | Added DNS resolution checks (`verifyResolvedWebhookHost`) rejecting any hostname that resolves to private, loopback, link-local, or multicast IPs, blocked embedded URL credentials, and disabled automatic redirects (`redirect: 'manual'`). |
| Missing Brute-Force & Flood Rate Limits | `server.ts` | 145, 600, 640 | Admin sign-in, first-run setup, and Android gateway polling endpoints lacked request rate limits, permitting unlimited password guesses or tight-loop polling. | Medium | Fixed | Added per-IP rate limiting on `/api/admin/auth/login` (10/min) and `/api/admin/auth/setup` (5/min), plus per-gateway rate limiting (120/min) in `requireGatewayAuth`. |
| Unbounded Rate-Limiter Map & Search Wildcards | `src/server/security.ts`, `src/server/db.ts` | 236 (`security.ts`), 48 (`db.ts`) | The in-memory rate-limit bucket map never evicted expired keys, and database search filters passed unescaped `%` and `_` wildcards into `LIKE`/`ILIKE` clauses. | Medium | Fixed | Added automatic expired-bucket pruning with a 10,000-entry cap in `checkRateLimit`, and escaped `%`, `_`, and `\` characters with `ESCAPE '\'` in all SQLite and PostgreSQL search queries. |
| Permissive Dev Host Allowlist & Missing Security Headers | `server.ts`, `vite.config.ts` | 95, 1020 (`server.ts`), 37 (`vite.config.ts`) | Vite `allowedHosts` accepted any arbitrary host header (`true`), and Express exposed `X-Powered-By` without baseline browser hardening headers. | Medium | Fixed | Restricted `allowedHosts` to `['.run.app', 'localhost', '127.0.0.1']` (plus configured `APP_URL` host), disabled `x-powered-by`, and added `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Permissions-Policy`. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Secrets & Credential Hashing | `src/server/security.ts` | Admin passwords are salted and hashed with `scrypt`, device Bearer tokens and client `X-API-Key` credentials are stored exclusively as SHA-256 hashes, and comparisons use `crypto.timingSafeEqual`. |
| Admin Session Storage | `src/App.tsx`, `src/server/security.ts` | Admin sessions use HMAC-SHA256 signed Bearer tokens held solely in React memory (never `localStorage` or `sessionStorage`) and signed with an environment secret or runtime random key. |
| Database Queries | `src/server/db.ts` | All SQLite and PostgreSQL queries use parameterized bindings with atomic transaction locking (`FOR UPDATE SKIP LOCKED` / `BEGIN IMMEDIATE`) for queue polling. |
| Access Control & Ownership | `server.ts` | All `/api/admin/*` management routes enforce `requireAdminAuth`, gateway routes verify both `X-Gateway-Code` and `Authorization: Bearer`, and `GET /api/v1/messages/:id` scopes lookups to the requesting `apiKey.id`. |
| Dependency Security | `package.json`, `bun.lock` | `bun audit` verified 276 packages with zero known vulnerabilities. |

## PoC Verification

### 1. DNS-Resolving Webhook Target & Redirect Bypass
#### Summary
| Field | Value |
|---|---|
| Issue Type | Outbound Webhook Target Validation (DNS & Redirects) |
| Impact | High |
| Affected File | `src/server/security.ts:179` & `server.ts:436` |
| Test Scenario | Submitting `webhookUrl: "https://127.0.0.1.nip.io/hook"` to `POST /api/v1/messages/send` or returning a `302` redirect toward `http://169.254.169.254/latest/meta-data/` |

#### How It Was Fixed
Webhook URLs now undergo both syntactic validation (`validateWebhookUrl`) and asynchronous DNS resolution verification (`verifyResolvedWebhookHost`) before saving or dispatching, and outbound `fetch` calls use `redirect: 'manual'`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Payload with `webhookUrl: "https://127.0.0.1.nip.io/hook"` arrives at `POST /api/v1/messages/send` (`server.ts:436`). | Enters webhook validation |
| 2 | `validateWebhookUrl` parses the URL, then `verifyResolvedWebhookHost` (`src/server/security.ts:196`) resolves `127.0.0.1.nip.io` via `dns.lookup` to `127.0.0.1`. | Loopback IP detected |
| 3 | `isDisallowedIp("127.0.0.1")` returns `true`, so `server.ts:437` returns HTTP `400` and `dispatchWebhook` uses `redirect: 'manual'` (`src/server.ts:224`). | **Blocked Safely** |

#### Conclusion
**Fix Verified** - Hostnames resolving to internal/loopback addresses are rejected before storage or dispatch, and redirects cannot pivot outbound requests to internal endpoints.

### 2. Admin Sign-In Brute-Force Protection
#### Summary
| Field | Value |
|---|---|
| Issue Type | Unthrottled Password Authentication Endpoint |
| Impact | Medium |
| Affected File | `server.ts:640` |
| Test Scenario | Sending more than 10 rapid `POST /api/admin/auth/login` requests from the same client IP within 60 seconds |

#### How It Was Fixed
Added an IP-scoped sliding-window rate check (`checkRateLimit`) at the entry of `/api/admin/auth/login` and `/api/admin/auth/setup` backed by bounded bucket pruning in `src/server/security.ts`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | 11th login request from the same IP arrives at `POST /api/admin/auth/login` (`server.ts:640`). | Enters auth handler |
| 2 | `checkRateLimit(\`admin-login:\${req.ip}\`, 10)` (`src/server/security.ts:239`) inspects timestamps within the last 60,000ms and finds 10 existing attempts. | Limit exceeded (`allowed: false`) |
| 3 | Handler immediately returns HTTP `429` without performing password verification (`server.ts:642`). | **Handled Safely** |

#### Conclusion
**Fix Verified** - Repeated password-guessing requests are throttled at 10 attempts per minute per IP before reaching `scrypt` verification.

### 3. Arbitrary Host Header Rejection on Dev Server
#### Summary
| Field | Value |
|---|---|
| Issue Type | Permissive Host Header Allowlist |
| Impact | Medium |
| Affected File | `server.ts:1020` & `vite.config.ts:37` |
| Test Scenario | Sending `GET /` with `Host: attacker.example.com` vs `Host: ais-dev-...run.app` |

#### How It Was Fixed
Replaced `allowedHosts: true` with an explicit allowlist `['.run.app', 'localhost', '127.0.0.1']` (plus `APP_URL` hostname when configured).

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request with `Host: attacker.example.com` hits Vite middleware (`server.ts:1032`). | Enters host check |
| 2 | Vite checks `server.allowedHosts` (`['.run.app', 'localhost', '127.0.0.1']`) and sees no match. | Host rejected |
| 3 | Vite returns HTTP `403`, while `.run.app` preview hosts receive HTTP `200`. | **Handled Safely** |

#### Conclusion
**Fix Verified** - Arbitrary host headers are blocked while Cloud Run preview and local hosts remain accessible.
