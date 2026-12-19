# Family admin password reset

## Entry and permissions

Settings → 家庭成员 → 当前家庭成员 (`/family`) keeps the existing name, username and relation list. Only family admins see 重置密码 beside other members. The existing extended `/api/family/members?familyId=…` response supplies the role. Both rows must match the selected family and the row matching the signed-in user ID must have role `admin`. Baby permissions play no part. Legacy rows lack the extended family ID and hide the action. The server remains responsible for checking active membership and authorization at submit time.

## Files and design

- `app/family/page.tsx` adds the action and allows long member labels to wrap.
- `components/user/AdminResetPassword.tsx` uses the existing Chinese UI, inputs, buttons, toast and store request helper. A native dialog handles focus and Escape. Masked, uncontrolled inputs clear on close and before the request, including when submission fails. Retrying requires re-entry. Success explains that the member needs to sign in again.
- `lib/growdesk/admin-reset.ts` checks visibility, inclusive 8–100 Unicode code points and exact confirmation without trimming.
- `app/api/auth/password/admin-reset/route.ts`, `lib/growdesk/bridge-policy.ts` and `lib/growdesk/bridge-endpoints.ts` add a POST-only GrowDesk bridge with no legacy write path. No existing changePassword client or generated API contract was found. The bridge uses the existing CSRF check and resolved session. The transport supplies Bearer authentication. Only member.userId as targetUserId and newPassword go to `/api/v1/auth/password/admin-reset`. Known errors use Chinese messages to avoid reflecting sensitive validation details. Only HTTP 200 with data.success true confirms success.
- `tests/unit/growdesk-admin-reset.test.ts` covers visibility, validation, routing, forwarding and errors. `tests/unit/admin-reset-ui.test.mjs` exercises the dialog in Chromium with an in-memory fetch mock.
- `evidence/tasks/ADMIN_RESET_PASSWORD/REPORT.md` records implementation and verification.

## Verification

All commands below passed on Node 22.23.3. Dependencies were installed with lifecycle scripts disabled and Prisma client generation used schema files only.

```bash
npm ci --ignore-scripts --no-audit --no-fund --prefer-offline --cache="$PWD/.npm-local"
CHECKPOINT_DISABLE=1 node_modules/.bin/prisma generate
node_modules/.bin/tsx --env-file=.env.test --test --test-concurrency=1 tests/unit/growdesk-{admin-reset,family-baby-members,identity-regressions,route-reachability}.test.ts tests/unit/settings-{navigation,page-ui}.test.mjs
TMPDIR="$PWD/scratch" node --test tests/unit/admin-reset-ui.test.mjs
npm run typecheck
npm run lint
NEXT_TELEMETRY_DISABLED=1 GROWDESK_ENABLED=true GROWDESK_API_URL=http://127.0.0.1:1 JWT_SECRET="$(openssl rand -hex 32)" npm run build
git diff --check
```

- 33/33 selected tests and 1/1 additional browser test passed. The first browser attempt lacked Playwright's bundled executable. The test now supports installed Chromium like the settings harness. The existing settings navigation test wrote its default screenshots under `/tmp/settings-navigation-screenshots` outside the requested workspace.
- Typecheck passed. Lint exited 0 with 1,144 warnings. Warnings in edited files concern unchanged imports and catch annotations.
- Build and standalone postbuild passed. Next reported 87/87 static pages compared with the supplied 89/89 baseline and listed the new dynamic route. Ten dynamic filesystem tracing warnings came from unchanged ChatGPT plan, backup and LLM modules.
- No database or live backend verification. The full unit and AI suites were omitted to respect database isolation. The standard pretest hooks run migrations. The two historical failures were outside this selection.

## Rollout

Deploy GrowDesk server support from commit `20a31f7` before enabling this frontend. Until then a missing endpoint may look like a missing member. Confirm in an isolated integrated environment that all target sessions are revoked and recovery codes remain intact. No deployment, merge, service changes or production calls were performed.
