# @cadence/web

React (Vite) booking SPA for invitees and the staff admin console.

In development, Vite proxies `/v1` to the API. In production the API serves this
build same-origin. Branding is controlled by `VITE_BRAND_*` env vars (see the
root `.env.example`).
