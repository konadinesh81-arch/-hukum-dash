# HUKUM DASHBOARD — BIG DADDY SYSTEM

## Included
- Existing JSON data format (`data/hukum.json`) retained with a safe versioned migration.
- SQLite-backed Express sessions (`data/sessions.sqlite`).
- bcrypt password hashes; AES-256-GCM encrypted Discord bot tokens.
- Multiple independent sessions per account; bot registration does not regenerate or destroy a dashboard session.
- Admin and reseller-managed User accounts, permission checkboxes, bot quotas, enable/disable.
- Discord bot registration/list/removal, server/channel browsing, announcements, presence, uploaded MP3/WAV playback.
- YouTube URL validation and embedded video preview only (not YouTube-to-Discord audio playback).

## Render deployment
1. Push this folder to a GitHub repository.
2. Create a Render Web Service from that repository. Runtime: Node.
3. Build command: `npm install`; start command: `npm start`.
4. Add environment variables:
   - `NODE_ENV=production`
   - `APP_SECRET`: at least 32 random characters.
   - `TOKEN_ENCRYPTION_KEY`: exactly 64 hexadecimal characters. Generate locally with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
   - `ADMIN_USER`: initial admin username.
   - `ADMIN_PASSWORD`: initial admin password, at least 12 characters.
   - `SESSION_NAME=hukum.sid`
5. Deploy, then open the Render URL and log in with the admin credentials.
6. Keep `APP_SECRET` and `TOKEN_ENCRYPTION_KEY` stable. Losing the encryption key makes saved bot tokens unreadable.
7. IMPORTANT: Render Free instances have ephemeral local storage and may sleep. SQLite sessions, JSON data and uploaded files can be lost on redeploy/restart. For durable production use, attach a persistent Render Disk mounted at `/opt/render/project/src/data` and `/opt/render/project/src/uploads` (or use a single parent mount at `/opt/render/project/src/persist` and configure paths accordingly). This build uses local `data/` and `uploads/`; without a persistent disk it is not durable.

## Existing data migration
Copy your existing `data/hukum.json`, `data/sessions.sqlite` (if present), and `uploads/` into the deployed service's persistent storage before first production use. The application preserves existing account/bot records and encrypts legacy plaintext tokens when recognized. Back up the original data first.

## Audio runtime
Discord voice requires working Opus and FFmpeg support. `@discordjs/opus` is installed for Opus encoding. MP3 decoding may require FFmpeg available in the Render runtime; if audio playback fails, install FFmpeg in the runtime image/build environment. WAV support depends on the file encoding.

## Important limitations
- The uploaded source ZIP contained only `server.js` and `public/index.html`; it did not include the former `package.json`, `script.js`, `style.css`, or the live database. Those missing frontend assets have been rebuilt, but cannot be byte-for-byte preserved.
- Voice filters, repeat-count and delay-settings are permission flags only because no implementation for those features was included.
- YouTube previews use YouTube's oEmbed metadata and embedded player. No YouTube audio extraction or Discord voice streaming is implemented.
- Test with a staging Discord bot/server before production. Respect Discord permissions, platform rules and API rate limits.
