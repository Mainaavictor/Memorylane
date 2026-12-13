# MemoryLane

MemoryLane stores album details in Supabase Postgres and image files in a private Supabase Storage bucket. An invite QR contains a random album token; anyone with that link can view and download its photos and add photos before the upload deadline.

## Set up Supabase

1. Create a Supabase project.
2. In the Supabase SQL Editor, run the migration files in order: `supabase/migrations/001_init.sql`, `supabase/migrations/002_expand_photo_contributor.sql`, then `supabase/migrations/003_add_photo_contributor_name.sql`.
3. Copy `.env.example` to `.env` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` from the project's API settings. A legacy anon key can be used as `VITE_SUPABASE_ANON_KEY`. These are public client keys; never put the service-role key in the frontend.
4. Install the Supabase CLI if needed, then link and deploy the guest function:

   ```sh
   npx supabase login
   npx supabase link --project-ref YOUR_PROJECT_REF
   npx supabase functions deploy guest --no-verify-jwt
   ```

   The guest function uses Supabase's `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` environment variables server-side. The migration keeps the Storage bucket private; the function validates invite tokens, upload deadlines, image signatures, file sizes and a basic per-album upload rate limit before storing guest uploads.

5. Run `npm install`, restart the dev server after changing `.env`, then run `npm run dev`.
6. Create an account and confirm it by email if email confirmation is enabled only if you want to organize albums. The verification link returns to `/dashboard` and signs the user in automatically. Log in, create an album, then share its QR code or invite URL. Guests can scan the QR code and open the album without logging in; their name and email are requested only when uploading. Guest names appear in the shared gallery; email addresses are masked from gallery viewers and are not verified. Use **Refresh photos** to load recent uploads.

To test from a phone on the same Wi-Fi, run `npm run dev:network -- --port 5173` and open `http://<computer-LAN-IP>:5173` on the phone. For a remote VS Code workspace, forward port 5173 in the Ports panel and open the forwarded URL. Use the URL shown in the phone's address bar when generating QR codes.

On Windows, direct LAN access may be blocked by Firewall. Only allow the dev-server port on a trusted Private network and local subnet; do not disable Firewall or expose the development server on a Public network. A VS Code forwarded URL or Vercel deployment is preferable for access from outside your home network.

## Push to GitHub and deploy

1. Check that `.env` is ignored by Git; do not force-add it. The checked-in `.env.example` is the template for local setup.
2. Push the project to a GitHub repository and import it into Vercel or Netlify.
3. Use Vite's defaults: build command `npm run build`, output directory `dist`. `vercel.json` and `public/_redirects` configure SPA fallbacks so direct invite links such as `/invite/<token>` open the app instead of returning a host-level 404.
4. In the hosting project's environment settings, add `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` for Production and Preview, then redeploy.
5. Apply `supabase/migrations/002_expand_photo_contributor.sql` and `supabase/migrations/003_add_photo_contributor_name.sql` to the Supabase project, then redeploy the guest function after updating it: `npx supabase functions deploy guest --no-verify-jwt`.
6. Set the deployed domain as Supabase Auth's Site URL and allow the deployed `/dashboard` URL in redirect URLs (also allow your local `/dashboard` URL for development). The Supabase guest function must be deployed to the same Supabase project.

## Access and limits

- The invite URL is a bearer link: anyone who gets it can view and download album photos and can upload until the deadline. **New link** invalidates the old invite token for future requests. Guest names are shown in the gallery; email addresses are stored with photo metadata, unverified, and masked for gallery viewers. An email is not an account or access credential.
- Photo download links are temporary signed URLs. Photos are limited to JPEG, PNG or WebP, up to 10 MB each. Uploads are limited to 30 per album per minute.
- The retention choice is saved but does not automatically delete photos. This app is not end-to-end encrypted.
- Keep the Supabase service-role key on the server only; never add it to `.env` variables prefixed with `VITE_`.

Run `npm run build` to type-check and build the app.
