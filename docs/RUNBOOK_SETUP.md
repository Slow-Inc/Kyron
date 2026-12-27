# KYRON Clean-Machine Setup & Smoke-Test Runbook

> Scope: **P8-05 (#67)** — Reproducible setup from a clean checkout without undocumented steps.

## 1. Prerequisites

- **Node.js 20+** (`node --version`); real AI answers with `bun run dev:ai` need **22.18+**
- **Bun 1.1+** (`bun --version`)
- Optional (only for live OpenCode Go LLM calls): `.env.opencode.local` containing `OPENCODE_GO_API_KEY` (gitignored; seeded local mode and all automated tests work without external credentials).

## 2. Clean Setup Steps

1. Install workspace dependencies:

   ```bash
   bun install
   ```

2. Run the prerequisite doctor:

   ```bash
   bun run doctor
   ```

   If any prerequisite is missing, the doctor exits non-zero and prints the exact recovery command.

3. Run the seeded smoke test (health, seeded workspace, RLS/security boundaries, and PostgreSQL backup/restore drill):

   ```bash
   bun run smoke
   ```

4. Run the full verification suite (docs lint, Biome lint, TypeScript typecheck across all packages, apps and `tests/`, and full Vitest suite):

   ```bash
   bun run verify
   ```

5. Build production bundles:

   ```bash
   bun run build
   ```

## 3. Start Local Seeded Demo (API + Web)

Start the seeded API (default port `4000`, or set `API_PORT=4020` if `4000` is in use):

```bash
bun run dev:api
```

In a second terminal, start the Next.js web app (pointing `API_BASE_URL` at the API port):

```bash
bun run dev:web
```

Sign in with `lead@example.com` (owner of `Atlas Auth` and `Beacon Billing API`) or `dev@example.com` (member of `Atlas Auth` only).

### Real AI answers

The demo uses scripted answers until an OpenCode server is configured. To ask the approved model (`opencode-go/deepseek-v4.1-flash`):

1. Put the provider key in `.env.opencode.local` as `OPENCODE_GO_API_KEY=...`. `bun run dev:ai` reads this file; the API does not.
2. In `apps/api/.env` (gitignored), set `OPENCODE_BASE_URL=http://127.0.0.1:4096` and `OPENCODE_SERVICE_AUTH` to at least 32 random letters and digits, for example from `openssl rand -hex 32`. Bun and Node.js read characters such as `$` differently. The API does not read the root `.env`, so also copy `KYRON_ENV` and `KYRON_SESSION_SECRET` from `.env.example` unless your shell sets them.
3. Start the OpenCode server in its own terminal (Node.js 22.18+), then restart the API:

```bash
bun run dev:ai
```

The API prints `KYRON answers come from the OpenCode server.` when it uses the real model. Each question sends the project's evidence (progress, GitHub activity, decisions, and matching document passages) to OpenCode Go and uses the plan's quota.

`dev:ai` listens on this computer only. For a hosted server, `OPENCODE_BASE_URL` must use `https://`.

### Discord bot

The bot links Discord accounts to KYRON accounts, connects channels to projects, answers questions about the project of a channel, and sends scheduling cards.

1. In the [Discord Developer Portal](https://discord.com/developers/applications), create an application and copy its bot token. To let the bot answer mentions, turn on **Server Members Intent** on the Bot page: without it Discord does not tell the bot who can read a channel. Everything else works without it. The bot does not need the other two privileged intents.
2. Add the bot to a test server with the scopes `bot` and `applications.commands` and the permissions View Channels, Send Messages and Read Message History. Do not give it Administrator. Discord then makes a role with the same name as the bot. People can pick that role instead of the bot when they type `@KYRON`, so rename it under Server Settings > Roles, for example to `KYRON bot role`.
3. Set `DISCORD_BOT_TOKEN` in `apps/api/.env` (gitignored) and start the API. It logs `Discord bot is ready` after it has registered the commands. Without the token KYRON runs without the bot. Run one API process per token.
4. Link your account: on the web page เริ่มต้นใช้งาน ask for a code, then type `/kyron-link` in Discord, pick the command from the list and paste the code. A code works once, within 10 minutes. A new code cancels the old one. Each person has one linked Discord account: linking again replaces it, which also removes an account that used a leaked code.
5. Connect a channel: send `/kyron-channel connect` in it. You must be Owner or Maintainer of the project and have Manage Channels in that channel. `/kyron-channel disconnect` or the web page เชื่อมต่อแอป removes the connection. Removing the last channel also stops scheduling cards.
6. Ask a question in a connected channel. Answers need an AI runtime, the same one as the web app.
   - `/kyron` answers only you. Nobody else sees the answer.
   - A message that mentions the bot gets a reply that the whole channel sees. The bot withholds it unless everyone who can read the channel has a linked account and access to the project. The server's owner, administrators and other bots count as readers, so use a private channel. It also withholds it when it cannot list the readers, for example in a server with 1,000 members or more.
   - The mention must be of the bot, which has an APP label in the list, and the question must be in the same message. Discord does not give the bot the text of a message that mentions only its role, so the bot then explains how to ask.
   - An answer stays in the channel. People who get access to the channel later can read it there, so check who is added.
   - `/kyron-help` explains the commands. It works for everyone, also in a direct message and before linking an account.
7. Send a scheduling card: `POST /api/v1/projects/:projectId/scheduling/requests/:requestId/deliver` with `{"channels":["web_inbox","discord_card"]}`, as the organizer or as an Owner or Maintainer. The web page นัดหมายและแจ้งเตือน does this when a request is created or gets a new time.
   - Each participant gets the card as a direct message from the bot, because in a channel other people would see it. The project must have a connected Discord (step 5), and the participant a linked account (step 4) and a server in common with the bot. Disconnecting the last channel stops the cards, and it also stops the buttons of cards that were sent.
   - The buttons work only from the account that is linked now. After linking another account, answer on the web.
   - ตอบรับ answers at once. ขอคุยเพิ่ม and ปฏิเสธ open a form for the reason, which only ปฏิเสธ requires. KYRON checks the person, the version and the time limit when ตอบรับ is clicked or the form is sent, not when the form opens. A second click changes nothing.
   - A card shows the status at the time it was sent or last clicked. It does not change by itself when someone else answers.
   - A card that could not be sent has the status `failed` and a reason in `lastError`. Call the same route again to retry: while the request is still open, cards that were sent are not sent again. After it closed (everyone accepted, or someone declined or asked to talk), the same call sends every participant its final status, without buttons. Discord recognises a retry only for a few minutes, so if its answer was lost, a later retry can give a second card. Both cards then work, and only the first answer counts.

Links made before migration `0021_discord_links` are not trusted, because anyone could type any Discord ID. Their owners must link again with a code.

### Data that stays

Without `DATABASE_URL`, the API keeps its data in memory and loses it when it stops. The page เชื่อมต่อแอป shows a warning. Set `KYRON_LOCAL_DATA_DIR` to a folder outside the repository to keep the data on this computer. Keep the same `KYRON_SESSION_SECRET` too: it also protects the calendar tokens in a development database. Run one API process per folder.

The folder also keeps its sample connections. Before you set up a real GitHub App or Google on it, use a new, empty folder. Otherwise the page shows a sample calendar or repository as connected.

### GitHub

1. Create a GitHub App with read-only access to Metadata, Issues and Pull requests. Add read-only Contents if KYRON should also show commits. Without it, KYRON leaves commits out.
2. Install the App only on the repositories that KYRON may read, and download a private key to a folder outside the repository.
3. Set `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY_PATH` for the API and restart it.
4. As Owner or Maintainer, open เชื่อมต่อแอป > GitHub then search and choose a repository. The list has every repository that the App may read, and only an Owner or Maintainer sees it. KYRON reads the chosen one once. Later, use ซิงก์ตอนนี้ on the GitHub page.

### Google Calendar

1. In Google Cloud, create an OAuth client of the type "Web application" and add the web app's address with `/oauth/google/callback` as a redirect address. Google accepts `https://` addresses and, for this computer only, `http://127.0.0.1` or `http://localhost`. It does not accept `http://` with a network address.
2. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `GOOGLE_REDIRECT_URI` for the API and restart it. Outside development also set `KYRON_CALENDAR_ENCRYPTION_SECRET` to at least 32 random letters and digits, for example from `openssl rand -hex 32`. The API does not start without it. Keep it: if it changes, everyone must connect their calendar again.
3. Open the web app at exactly the address in `GOOGLE_REDIRECT_URI`, including the port, and sign in there. The sign-in belongs to one address, so another address cannot finish the connection. Run one API process: it remembers in memory who is on Google's page, and it books one meeting at a time. If it restarts while somebody is there, that person starts the connection again.
4. Open เชื่อมต่อแอป > Google Calendar. Each person connects their own calendar and allows both permissions at Google. Do this in a browser: the Windows app opens Google in the browser, where the person is not signed in to KYRON, so the connection cannot finish there.

When a booking ends without an answer from Google, the request goes on only with the same Google account and with the Google settings of step 2 in place. If that account cannot be used any more, or the organizer has left the project, ask the organizer whether the meeting is in that calendar. Create a new request only if it is not there.

## 4. Hosted Database (Supabase)

Use a Supabase project that only KYRON uses. Set `DATABASE_URL` in the shell, then run:

```bash
bun run db:migrate
```

A hosted database starts empty: it has no sample accounts and no projects. KYRON has no page for this yet, so add the first Owner and the first project in the SQL Editor. Change the names and the email first, and write the email in lower case:

```sql
BEGIN;
INSERT INTO workspaces (id, slug, name) VALUES ('ws-1', 'my-team', 'My Team');
INSERT INTO users (id, email, display_name) VALUES ('user-owner', 'owner@example.com', 'Owner');
INSERT INTO projects (id, workspace_id, slug, name, summary)
  VALUES ('proj-1', 'ws-1', 'my-project', 'My Project', 'What the project is for');
INSERT INTO project_memberships (id, workspace_id, project_id, user_id, role)
  VALUES ('mem-1', 'ws-1', 'proj-1', 'user-owner', 'owner');
COMMIT;
```

Owners and Maintainers add everybody else on the Team page, by email. KYRON sends no invitation, so tell the person which email to use.

### Sign-in and registration

Set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` for the API and for the web app. The API then refuses the sample sign-in by email alone. Outside development the web app shows no sign-in form until both are set.

The sign-in page asks Supabase which ways are turned on, so everything below is a setting in the Supabase dashboard under **Authentication**. KYRON needs no restart.

1. **Confirm email** stays on. An account in KYRON belongs to whoever confirms its email. While this is off, the API refuses every Supabase sign-in and writes the reason in its log, also when sign-ups are off. Before you turn it on again, look under **Users** and delete everyone who registered in that time, and everyone who got another way to sign in (**Providers**) in that time, also people that you know. Supabase marked those emails as confirmed although nobody checked them. They register again afterwards, and keep their KYRON account.
2. **Allow new users to sign up** decides who can register. Turn it on only after the steps below. When it is on, anybody who can open the web app can make an account, and that account sees no project until an Owner or Maintainer adds it on the Team page. When it is off, the page offers no registration, and a first sign-in with Google, Microsoft or GitHub is refused too. Add each person under **Users > Add user > Create new user** then, with a password and **Auto Confirm User**. An invitation does not work, because KYRON has no page for its link.
3. Under **URL Configuration**, set the **Site URL** to the web address and add this **Redirect URL**, with your own address: `https://kyron.example.com/oauth/supabase/callback`. The Windows app needs no entry of its own: it takes the answer on `127.0.0.1`, which Supabase always allows (`IsRedirectURLValid` in Supabase Auth v2.200.0). Google, Microsoft and GitHub sign-in need an `https://` web address (outside `localhost` / `127.0.0.1`) for full PKCE protection: without HTTPS the browser does not expose `crypto.subtle` and cannot SHA-256 hash the PKCE secret.
4. Supabase's own mail service is for trials: it sends only a few emails an hour, and only to members of the Supabase organization. Set up your own **SMTP** before other people register by email.
5. Under **Emails > Templates**, change these templates before you turn sign-ups on. Supabase may ask for your own SMTP first.
   - **Confirm sign up** and **Magic link or OTP**: show the code `{{ .Token }}`, and take out the link `{{ .ConfirmationURL }}`. For example: `<p>Your KYRON code is {{ .Token }}. Do not give it to anybody. If you did not ask for it, ignore this email.</p>`
   - **Reset password** and **Change email address**: take out the link, and put no code there, neither `{{ .Token }}` nor `{{ .TokenHash }}`. KYRON does not use these emails. This is a condition for a safe sign-in and not only tidiness: KYRON trusts an email that Supabase calls confirmed, and these emails can change which one that is. Leave **Secure email change** on as well.
   - In the settings of the **Email** provider, let the code be 8 digits and end after 600 seconds.
6. Turn on the providers that you want. Each one needs an OAuth app with this callback address, where `<project-ref>` is the first part of `SUPABASE_URL`: `https://<project-ref>.supabase.co/auth/v1/callback`

| Provider | Where to make the OAuth app | What to set |
| --- | --- | --- |
| Google | Google Cloud Console > Google Auth Platform > Clients, type **Web application**. It may be in the project of the calendar connection, but make a separate client | The callback address under **Authorized redirect URIs** |
| Microsoft | Microsoft Entra admin center > App registrations | The callback address as a **Web** redirect URI. Under **Token configuration** add the optional claim `email`, and add `xms_edov` to the ID token in the **Manifest** |
| GitHub | GitHub > Settings > Developer settings > OAuth Apps. This is not the GitHub App that syncs repositories | The callback address as **Authorization callback URL** |

KYRON refuses every account that uses Microsoft without `xms_edov`, and writes the reason and the ID of the Supabase user in the API log. The claim says whether Microsoft has checked that the email belongs to the person. Without it Supabase takes every email from Microsoft as confirmed, and in some Microsoft organizations an administrator can write any email there. After you add the claim, people sign in with Microsoft once more. If Microsoft sends the claim and it says no, signing in again does not help: delete the user in Supabase, and let the person register with the code from the email and without Microsoft. If the person did not add Microsoft to the account, delete the whole user in Supabase, also when you know the person: a password on that user may belong to somebody else. To let in only your own organization, enter its address as the **Azure Tenant URL** in Supabase.

The email of the KYRON account must also be the confirmed main email of the person at every service that the account uses. Otherwise KYRON refuses the person, also with a password, and the log says `not the confirmed main email`. The person can make that email the main one at the service again, and then sign in with the service once more.

Confirm nobody by hand later, for example with SQL: KYRON trusts only an email that the person has confirmed, or a user that was added with **Auto Confirm User**. Under **Emails > SMTP Settings**, leave the minimum interval between emails to one user at 60 seconds.

Leave **Allow manual linking** off, because it lets a person remove the identity that KYRON checks. Leave other providers and SAML off as well: KYRON refuses users who have one.

To register, a person enters an email, then the code from that mailbox, and only then a name and a password. While sign-ups are on, the same steps set a new password for an account that exists. The links have to leave the templates because opening one confirms a request that somebody else may have made with that email. The code is only of use to the person who made the request. KYRON cannot see the templates, so check them yourself: register once, and look at the email. If somebody opened such a link by mistake, delete that user under **Users** in Supabase and register again.

This needs Supabase Auth 2.198.0 or later. Older versions keep a password that was set before the email was confirmed. The hosted service is up to date. For your own server, look at `version` in the answer of `<SUPABASE_URL>/auth/v1/health`, with the publishable key in the header `apikey`.

After you delete a user in Supabase, a KYRON session that is already open ends within an hour.

After a change, check it once in a browser and once in the Windows app: sign in, cancel on the page of the provider, and sign in with another account.

KYRON does not use Supabase's Data API. Migration `0022_supabase_public_roles` removes the rights of `anon` and `authenticated` on every table, sequence and function that the migration user owns in `public`, so another app that reads the same schema through the Data API would stop working. You can also turn the Data API off in the project's settings.

To check a project, run this in the SQL Editor. It should list no KYRON tables or functions:

```sql
SELECT oid::regclass::text AS object, relowner::regrole AS owner
FROM pg_class, aclexplode(relacl) AS acl
WHERE relnamespace = 'public'::regnamespace AND acl.grantee::regrole::text IN ('anon', 'authenticated')
UNION
SELECT oid::regprocedure::text, proowner::regrole
FROM pg_proc, aclexplode(proacl) AS acl
WHERE pronamespace = 'public'::regnamespace AND acl.grantee::regrole::text IN ('anon', 'authenticated');
```

If it lists a KYRON object, look at the owner:

- **The user in `DATABASE_URL`:** migration `0022` has not run on this database, or someone granted the rights again later. Run `bun run db:migrate`. If the object is still listed, revoke the rights by hand.
- **Another user:** the migration skips objects of other users. Sign in as the owner and revoke the rights.

## 5. Background worker

The worker is a second process beside the API. It works through the recorded changes (`outbox_events`), sends scheduling cards again when Discord did not take them, and refreshes the bound GitHub repositories. Without it nothing is lost: people can still send a card or sync a repository by hand, and the recorded changes wait. It works with any PostgreSQL setup (local or hosted).

1. Run `bun run db:migrate` first. The worker needs migrations `0024_background_jobs` and `0025_final_scheduling_cards`.
2. Give it the same `DATABASE_URL` as the API. For the cards also set `DISCORD_BOT_TOKEN`, and for GitHub `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY_PATH`, with the same values as the API. It needs no session secret. It cannot use the local demo database, which belongs to one process.
3. Start it from the root of the repository. Bun also reads `apps/api/.env`:

```bash
bun run worker
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `GITHUB_SYNC_INTERVAL_MINUTES` | `15` | How often each repository is refreshed, from 1 to 1440 |
| `WORKER_HOST` and `WORKER_PORT` | `127.0.0.1` and `4001` | The address of the health page |

`http://127.0.0.1:4001/health` answers `200`, or `503` while the worker cannot work through a queue, for example without its database. `failing` names those queues, and `database` when the queues cannot be counted. The page shows nothing of any project.

A job that fails does not change the `200`, so watch the numbers of each queue too. `retrying` counts the jobs whose last try failed, and `failed` those that KYRON has given up on, or the repositories whose last refresh failed. If every waiting card is also in `retrying`, check `DISCORD_BOT_TOKEN`. `lagSeconds` is how long the oldest job has been due, so a value that keeps growing means that the worker does not keep up.

You can run more than one worker: each job is claimed in the database. A failed job waits 1 minute, then 2, 4 and so on up to 64, and stops after 8 attempts. If a worker dies in the middle of a job, the next one takes the job over after a minute or two, and a repository after its usual interval. Stop a worker with Ctrl+C or `SIGTERM`: it finishes the job in hand, for up to 20 seconds.

After the last attempt a person has to act:

- **A card:** the organizer, an Owner or a Maintainer sends the cards of the request again with `POST /api/v1/projects/<project>/scheduling/requests/<request>/deliver`. A card then gets all its attempts back. The scheduling page has no button for this yet, but people can always answer there.
- **A recorded change:** an Owner or Maintainer lists them with `GET /api/v1/projects/<project>/outbox/failed` and replays one with `POST /api/v1/projects/<project>/outbox/<id>/replay`. The web app has no page for this yet.
- **A repository:** nothing. It is tried again after each interval, as an Owner or Maintainer of its project. The GitHub page shows that its data is old. The worker leaves out a project that has no Owner or Maintainer.

## 6. Desktop App (Windows)

The app opens the same web app as the browser ([ADR 0003](adr/0003-desktop-app-opens-the-web-app.md)). Electron itself is downloaded the first time you run or package the app, not by `bun install`.

With the demo from section 3 running, start the app and enter `127.0.0.1:3000`:

```bash
bun --filter @kyron/desktop dev
```

Build the installer at `apps/desktop/release/KYRON-Setup.exe`. Set `KYRON_DESKTOP_SERVER` to the public web address to skip the address prompt:

```bash
bun --filter @kyron/desktop dist
```

To offer it for download, raise `version` in `apps/desktop/package.json`, publish the file, for example as a GitHub Release asset, then set `DESKTOP_DOWNLOAD_URL` for the web app. The download button stays hidden while the variable is empty or is not an `https://` link (`http://` is allowed only for localhost). For the newest GitHub Release the link is `https://github.com/Slow-Inc/Kyron/releases/latest/download/KYRON-Setup.exe`.

The installer is not signed, so Windows may warn before running it.

## 7. Recovery for Common Issues

| Symptom | Cause | Recovery |
| --- | --- | --- |
| `bun: command not found` | Bun not installed or not on `PATH` | Install Bun from `https://bun.sh/docs/installation` and reopen shell |
| `node_modules directory missing` | Dependencies not installed | Run `bun install` at repo root |
| `EADDRINUSE` on port `3000` or `4000` | Port already occupied | Set `API_PORT=4020`, `WEB_ORIGIN=http://127.0.0.1:3020`, `API_BASE_URL=http://127.0.0.1:4020` and start Next.js with `-p 3020` |
| Live LLM calls unavailable | `.env.opencode.local` absent | Create gitignored `.env.opencode.local` with `OPENCODE_GO_API_KEY=...` or use seeded local mode |
| Nobody can sign in through Supabase, and KYRON does not accept the sign-in | The API log shows `Supabase sign-in is refused` | `Confirm email is off`: follow step 1 of "Sign-in and registration" in section 4: first delete users, then turn it on. `did not give its settings`: check `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and whether Supabase is available. Delete nobody then |
| Google, Microsoft or GitHub sends people to another page than KYRON | The web address is missing in Supabase | Add the redirect URL of section 4 |
| The email of a registration has a link and no code | The templates in Supabase are unchanged | Change the templates of section 4 |
| KYRON does not accept the sign-in of one person | The API log shows `The sign-in of Supabase user ... is refused` | `Microsoft did not confirm`: add `xms_edov` as in section 4, then sign in with Microsoft again. If the claim is there already, delete the user in Supabase and let the person register by email, without Microsoft. `not the confirmed main email`: make the email the main one at that service, then sign in with it again. `Nobody confirmed the email`, or the person did not add that service, or the log names one that KYRON does not offer: delete the user in Supabase and let the person register again |
| Discord commands do not appear or answer | The API log shows `Discord ... failed` or `Discord bot stopped` | `login failed: ... [TokenInvalid]` or close code 4004: set the current `DISCORD_BOT_TOKEN`. Any other login error: check that the API can reach Discord. Then restart the API. If only a private channel is refused, let the bot view it |
| KYRON cannot reach the AI provider | The API log shows `OpenCode ... failed (...)` | `unreachable`: start `bun run dev:ai`. `HTTP 401`: use the same `OPENCODE_SERVICE_AUTH` for both processes. `APIError`: check the provider key. `timed out`: check the plan's quota first, because OpenCode keeps retrying when the provider limits requests |
