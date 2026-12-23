# JobTicker

JobTicker is a personal job-hunt tracker. It keeps one job list per
profile: listings that fit the pay, distance, and kinds of work set
in Settings, checked to make sure they are still open. Saved and
applied jobs are tracked by stage, and nothing is ever applied for
automatically — JobTicker never applies for you and never contacts
an employer.

This is the privacy-scrubbed public source. It contains no one's
profiles, leads, tracker rows, resumes, applications, crawl
history, or locations, and no secret values. A fresh install
starts empty.

## First run: the first account becomes the admin

There is no pre-made account and no reserved username. Open the
app on a fresh install and create the first account with whatever
username you choose (the normal rules: 3-24 characters, letters
and numbers only), a password, and an email for password-reset
codes. That first account is the admin: it gets its own blank
profile, approves or denies later join requests from the Admin
panel, and manages accounts there. Everyone after the first
account joins by request: username, password, a required email,
and a short reason; a 6-digit code verifies the email, and then
the request waits for the admin's approval (the admin can turn
approval off for testing in the Admin panel; email verification
stays on either way).

Set your home location, pay floor, distance, and target roles in
Settings, and paste your resume there if you want fit notes
written against it.

## Automation secrets (you set these; none ship in the source)

Two shared secrets let scheduled automation work without a
sign-in. Neither value exists in this source, and the stored
hashes start empty, so both paths refuse everything until you set
them:

- **Crawl import secret** — presented by an external crawl to
  `queueCrawlImport` (and by the `processCrawlImportQueue`
  drain) when it drops off finished crawl results.
- **Schedule secret** — presented by scheduled refreshes to
  `refreshLeads` / `refreshAllProfiles`.

To set them: sign in as the admin, open Settings → Open admin
panel → Automation secrets, paste a long random value for each
(32+ characters), and save. Only the SHA-256 hash is stored
server-side; the plain value lives only in the schedule or crawl
definition that presents it. Never commit a plain secret to this
repository. Setting a new value rotates the secret and the old
one stops working immediately.

Schedules themselves are not included in this export. Recreate
them against your own install with your own secrets: a periodic
`refreshAllProfiles` (or `refreshLeads` per profile) carrying
the schedule secret, and, if you run an external crawl, a frequent
`processCrawlImportQueue` drain carrying the crawl import
secret.

## Recreating the app

JobTicker is a TypeScript web artifact (a Muse space): a React
client in `client/`, server actions in `server/src/actions.ts`,
the schema in `server/src/schema.ts`, and Drizzle SQL migrations
in `drizzle/`. Copy these files into a fresh space of the same
runtime; the platform generates the privileged-contract plumbing
(`server/.generated/`, not included here), runs the migrations
against an empty database, and the first account you create
becomes the admin as described above. `package.json` references
the platform SDK by a local file path, as spaces of this runtime
do.

Notes for whoever runs it:

- Calendar dates use the America/New_York timezone (`NY_TZ` in
  `server/src/actions.ts`); change that constant if your install
  lives elsewhere.
- The starter profile's criteria (pay floor, distance, exclusions)
  are generic defaults in `BLANK_TEMPLATE`; every profile edits
  its own in Settings.
- Crawl assignments hunt wherever the profile's home location and
  criteria point; no city or employer list is baked in.
- The scrubbing/export tooling that produced this bundle is not
  included in it: the scrubber's own pattern list names the
  identifiers it removes, so publishing it would disclose them.
  Everything needed to run JobTicker is here; the one-click
  publishing tool stays with the original install.

No license file is included in this export.
