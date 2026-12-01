# SmartAttend AI — Frontend

React 18 + TypeScript (strict) + Vite + Tailwind CSS 3, TanStack Query, React Router, React Hook Form + Zod, Recharts, lucide-react. Fonts are self-hosted via `@fontsource` (no runtime font CDN).

## Run
```bash
npm install
npm run dev        # http://localhost:5173 — proxies /api to http://localhost:8000
npm run build      # typecheck + production bundle in dist/
npm test           # Vitest + React Testing Library
npm run lint       # tsc --noEmit
npm run e2e        # Playwright smoke (needs dev server + backend running; run `npx playwright install` once)
```

## Structure
- `src/api/` — typed client (`client.ts`: cookies, `X-CSRF-Token` from `sa_csrf`, error envelope → `ApiError`), DTO types mirroring `backend/app/schemas.py`, endpoint wrappers + query keys.
- `src/auth/` — `AuthProvider` (`GET /auth/me`), role helpers.
- `src/components/layout/` — app shell (248 px sidebar ≥1280 px, 72 px rail at tablet, drawer on mobile), logo.
- `src/components/ui/` — buttons, status chips (icon + text, never colour-only), dialogs/drawers with focus trap, toasts, skeleton/empty/error states, chart frame with table alternative.
- `src/pages/` — one file per PRD §5 screen.
- `src/lib/useCamera.ts` — explicit-start camera hook; stops all tracks on stop/unmount.

## Design tokens
PRD §4 colours are CSS variables in `src/index.css` (RGB triplets) mapped to semantic Tailwind names in `tailwind.config.ts` (`bg-canvas`, `bg-surface`, `text-brand-text`, `ring-focus`, …). Use the semantic names, not hex values.

## Live attendance notes
- Frame loop sends at most one request in flight: ~4 fps normally, ~10 fps while any track is in `CHALLENGE`.
- `processed:false` + `droppedReason` (BUSY/STALE/OUT_OF_ORDER/PAUSED/RATE_LIMITED) is normal backpressure.
- `503 ENGINE_NOT_READY` shows the engine-unavailable state; manual attendance stays available.
- Names are drawn only on `VERIFIED` / `ALREADY_MARKED` tracks; overlays older than 1.5 s are cleared.
