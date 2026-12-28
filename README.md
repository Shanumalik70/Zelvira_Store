# Zelvira Store

Server-backed women's lingerie store for Netlify Functions + Neon Postgres.

## Required Netlify environment variables

Set these in Netlify only. Never commit real values or send secrets in chat.

- `DATABASE_URL`
- `ADMIN_PASSWORD`
- `SESSION_SECRET` — long random value, at least 32 characters
- `RAZORPAY_KEY_ID`
- `RAZORPAY_KEY_SECRET`
- `SHIPROCKET_EMAIL`
- `SHIPROCKET_PASSWORD`
- `SHIPROCKET_PICKUP_LOCATION` (optional)

After changing environment variables, redeploy without cache and verify `/api/store`, admin login, and a test order placed by the owner.

## Security notes

- Keep this repository private.
- Razorpay and Shiprocket secrets stay server-side only.
- Rotate `SESSION_SECRET` after deploying the 28 December 2026 security fixes; existing admin/customer tokens will be invalidated.
- The public store API returns only storefront settings. Pickup and Shiprocket operational settings are admin-only.
- Run `npm test` before deployment.
