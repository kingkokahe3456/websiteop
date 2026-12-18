# Brandora AI — AI logo generator (HTML/CSS/JS + Supabase + kie.ai + Stripe)

Frontend: plain `public/` (HTML/CSS/JS). Backend: small Vercel serverless functions in `api/` (keeps kie.ai/Stripe/service keys off the browser).

## How credits work
- Every new account gets **5 free credits** (trigger in `schema.sql`; change via admin setting `signup_credits`).
- **1 credit = 1 logo concept** (`credits_per_concept`). A request of N variations costs N credits, charged atomically up-front; failed concepts are refunded automatically.
- Credit packs (Stripe Checkout, one-time, USD): Starter $20 → 599, Creator $59 → 1000, Studio $100 → 1599. Editable in Admin > Plans.
- Credits are added **only** by the signature-verified Stripe webhook (`/api/webhook`, idempotent). Refunds claw back credits proportionally.

## Setup
1. Supabase SQL editor: run `supabase/schema.sql` (fresh project). Auth > URL Configuration: set Site URL + Redirect URLs (`http://localhost:3000`, your Vercel URL). Auth > Providers > Email: decide whether "Confirm email" is on (on = safer against free-credit abuse).
2. `public/config.js` already has your Supabase URL + publishable key and the app name.
3. `.env`: paste `SUPABASE_SERVICE_ROLE_KEY` (service_role or `sb_secret_...`), later Stripe keys. kie.ai key is in `.env`.
4. Register in the app, then in SQL: `update profiles set role='admin' where email='you@example.com';`
5. Local: `npm i && npx vercel dev`. Stripe test: `stripe listen --forward-to localhost:3000/api/webhook` (card 4242 4242 4242 4242).
6. Deploy: `npx vercel`; add all `.env` values in Vercel > Settings > Environment Variables; create Stripe webhook `https://<domain>/api/webhook` with events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `payment_intent.payment_failed`, `charge.refunded`.

## Image provider
kie.ai (default; async: `/api/generate` creates tasks, browser polls `/api/status`, results saved to private Supabase Storage). Model: admin setting `kie_model` (default `seedream/4.5-text-to-image`; other models may need different params in `kieCreate`, `api/_lib.js`). Hugging Face fallback: set `image_provider` to `"huggingface"` and add `HF_TOKEN`.

## Before launch
- Verify kie.ai's and the model's commercial-use terms. Legal pages are templates: get a lawyer to review.
- Free credits can be farmed with throwaway emails: keep email confirmation on, and watch `credit_ledger` / set `daily_generation_limit`.
- Pricing check: per-credit price is 3.3¢ (Starter), 5.9¢ (Creator), 6.3¢ (Studio), so larger packs cost more per credit. Change in Admin > Plans if unintended. Also make sure your kie.ai cost per image is below your lowest per-credit price.
- Written without network access: not run against Supabase/Stripe/kie.ai. Test the full flow (signup → generate → buy → webhook → refund) in Stripe test mode first.

## Hosting on Netlify (alternative to Vercel)
`netlify.toml` + `netlify/functions/*` wrap the same `api/*.js` handlers. Deploy: connect the repo (or drag the project folder via Netlify CLI `netlify deploy --prod`), no build command, publish dir `public`. Add all `.env` values under Site settings > Environment variables. Stripe webhook URL stays `https://<site>/api/webhook`. Notes: Netlify sync functions time out at ~10s (up to 26s on paid plans): fine for the kie.ai flow, but the Hugging Face fallback (slow, synchronous) may time out. Full-resolution PNG responses are capped at ~6 MB by Netlify.
