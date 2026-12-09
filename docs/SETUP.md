# Hilton Junior School — setup and release guide

The application is built for Cloudflare Workers + D1 + R2. It is currently source code on the `preview` branch. It has **not** been deployed and has no live database or storage bucket yet.

## 1. Cloudflare resources

Create these resources in the Cloudflare account that will own the school website:

- A D1 database named `hilton-school-db`.
- An R2 bucket named `hilton-school-media`.
- A Workers project named `hilton-junior-school`.

Copy the D1 database ID into `wrangler.jsonc`, replacing `REPLACE_WITH_D1_DATABASE_ID`. Keep the database name and binding `DB`, and the R2 binding `MEDIA`, unchanged unless you also update the code.

## 2. Apply the database migration

With Wrangler installed and authenticated:

```sh
npx wrangler d1 migrations apply hilton-school-db --remote
```

The initial migration creates staff accounts, sessions, editable website content, admissions, enquiries, settings and rate-limit tables. It seeds the school name, location, motto and telephone number.

## 3. Set the one-time administrator setup secret

Generate a long random secret (at least 32 characters) and store it as a Worker secret:

```sh
npx wrangler secret put BOOTSTRAP_SECRET
```

Do not commit this secret to GitHub or place it in frontend code. The first administrator is created by sending a POST request to `/api/auth/bootstrap` with JSON containing `secret`, `name`, `email` and a unique password of at least 12 characters. Example:

```sh
curl -X POST https://YOUR-WORKER-URL/api/auth/bootstrap \
  -H "Content-Type: application/json" \
  -d '{"secret":"YOUR_BOOTSTRAP_SECRET","name":"School Administrator","email":"admin@example.com","password":"USE_A_LONG_UNIQUE_PASSWORD"}'
```

Run this once only. After the first account exists, the endpoint permanently refuses further bootstrap attempts. Sign in at `/admin.html`. Create individual staff accounts there; do not share administrator credentials.

## 4. Deploy to a preview Worker

Review the code and school-approved content first. Then deploy the `preview` branch to a non-production Worker environment. Do not point the production school domain at it until the school has reviewed and approved the site.

## 5. Before public launch

- Replace the temporary H monogram with the school's official logo file.
- Upload only authentic, school-approved photographs.
- Complete and verify the school's history, leadership, curriculum, academic programmes, admissions requirements, email and physical address.
- Test all forms, staff roles, uploads, backups and account recovery.
- Configure a custom domain only after written approval.
- Set a backup and retention policy for D1 and R2.
- Consider Cloudflare Turnstile and stronger edge rate limiting before opening forms widely.

## Current functional areas

- Responsive public website sections: Home, About, Academics, Admissions, Student Life, News & Events, Gallery and Contact.
- Public admissions and general enquiry forms.
- Staff sign-in and role-based administration: Super Admin, Headteacher, Admissions Officer and Content Editor.
- Content creation, editing, publishing, draft status and image/document uploads.
- Admissions and enquiry review/status management.
- School contact and identity settings.
- D1-backed records and R2 media storage.

## Important limitations

- This repository contains the application source and migration only. Cloudflare resources, secrets, domain, deployment, live data and backups still need to be configured in the school's Cloudflare account.
- The H crest in the first design is a temporary text mark, not the school's official logo.
- Public-facing school facts and imagery must be verified by Hilton Junior School before launch.
- The admissions form records enquiries/applications for staff review; it does not automatically grant admission or collect payment.
