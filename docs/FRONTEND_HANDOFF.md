# Frontend handoff

## Edit and deploy

- Source repository: https://github.com/bn-19/local-ai-lab
- Production branch: `main`. Create a separate feature branch for UI work.
- Use the hosted workspace linked in the [README](../README.md).
- Vercel project: `local-lab`, team `bn-19s-projects`.
- GitHub is connected to the existing Vercel project. Pushes and merges to `main` automatically deploy production; other branches get previews, subject to Vercel contributor permissions.
- Vercel builds only `web/`: `npm ci`, `npm run build`, output `dist`, Node 22. No backend dependencies or private data enter the frontend bundle.
- Frontend source: `web/index.html`, `web/src/app.js`, `web/src/api.js`, `web/src/dashboard.js`, `web/src/styles.css`, `web/src/activity.js`, `web/src/activity-state.js`. No browser runtime dependencies; LinkeDOM is a development dependency for browser-free DOM tests.
- Checks: install test dependencies with `npm --prefix web ci --ignore-scripts`, then `npm --prefix web test` and `npm --prefix web run build`. Run the companion with `npm run dev` and open `/app/` for real tasks. The standalone frontend runs on port 4175 with `npm --prefix web run dev`. To pair it with the local companion during development, start the companion with `LOCAL_LAB_ORIGIN=http://127.0.0.1:4175 npm run dev`.

## Workspace

The native app opens Conversation when the companion supports it. Files, monthly reports and reusable model builds run as cards in the chat (`web/src/result-card.js`, the trends engine in card mode and the tool builder); saved one-off work is listed on the Models page. One-time CSV, text and document tasks stay in the workspace (More › One-time task). Activity shares the same paired session. The build and development server use the same public-file list in `web/scripts/assets.mjs`.

## Backend boundary

Follow `docs/LOCAL_API_CONTRACT.md`. API endpoint is fixed to `http://127.0.0.1:4173`; no cloud proxy. Both local and hosted pages require explicit bearer pairing. Token is generated at `.local-lab/pairing-token` (0600), held only in tab memory, and cleared on disconnect/navigation. No token in URL, storage or bundle.

Set the backend allowlist to the exact hosted origin you use. Browser requests use `targetAddressSpace:'loopback'`, no-store, omit cookies and reject redirects. Hosted pages never probe loopback before pairing. CSP allows only self and that fixed loopback endpoint. Browser permission/CORS/auth failures are surfaced; no security-disabling flags.

The workspace sends selected files directly to the companion. Task views display recorded progress and allow cancellation. The normal workflow uses the local queue. [API contract](LOCAL_API_CONTRACT.md)

Design guidance: Impeccable and [Unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky (heydamir), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), adapted to the existing product palette and layout. See [Release verification](RELEASE_VERIFICATION.md) for the results and scope of earlier checks.
