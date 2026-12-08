# Frontend handoff

## Edit and deploy

- Private repository: https://github.com/bn-19/local-ai-lab
- Production branch: `main`. Create a separate feature branch for UI work.
- Live site: https://local-lab-bn-19s-projects.vercel.app
- Vercel project: `local-lab`, team `bn-19s-projects`.
- GitHub is connected to the existing Vercel project. Pushes and merges to `main` automatically deploy production; other branches get previews, subject to Vercel contributor permissions.
- Vercel builds only `web/`: `npm ci`, `npm run build`, output `dist`, Node 22. No backend dependencies or private data enter the frontend bundle.
- Frontend source: `web/index.html`, `web/src/app.js`, `web/src/api.js`, `web/src/dashboard.js`, `web/src/styles.css`, `web/src/activity.js`, `web/src/activity-state.js`. No browser runtime dependencies; LinkeDOM is a development dependency for browser-free DOM tests.
- Checks: install test dependencies with `npm --prefix web ci --ignore-scripts`, then `npm --prefix web test` and `npm --prefix web run build`. Run the companion with `npm run dev` and open `/app/` for real tasks. The standalone frontend runs on port 4175 with `npm --prefix web run dev`. To pair it with the local companion during development, start the companion with `LOCAL_LAB_ORIGIN=http://127.0.0.1:4175 npm run dev`.

## Workspace

The native app opens Conversation when the companion supports it. Create a tool, CSV trends, saved tasks and Activity share the same paired session. One-time CSV, text and document tasks are available from the workspace. The build and development server use the same public-file list in `web/scripts/assets.mjs`.

## Backend boundary

Follow `docs/LOCAL_API_CONTRACT.md`. API endpoint is fixed to `http://127.0.0.1:4173`; no cloud proxy. Both local and hosted pages require explicit bearer pairing. Token is generated at `.local-lab/pairing-token` (0600), held only in tab memory, and cleared on disconnect/navigation. No token in URL, storage or bundle.

Backend allowlist must match the exact live origin above. Browser requests use `targetAddressSpace:'loopback'`, no-store, omit cookies and reject redirects. Hosted pages never probe loopback before pairing. CSP allows only self and that fixed loopback endpoint. Browser permission/CORS/auth failures are surfaced; no security-disabling flags.

The workspace sends selected files directly to the companion. Task views display recorded progress and allow cancellation. The normal workflow uses the local queue. [API contract](LOCAL_API_CONTRACT.md)

Design guidance: Impeccable and [Unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky (heydamir), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), adapted to the existing product palette and layout. This revision was checked with Node tests and the static build; the browser acceptance above applies to its stated earlier revision.
