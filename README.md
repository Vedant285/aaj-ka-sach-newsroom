# Aaj Ka Sach - standalone newsroom automation

This folder is a complete, independent GitHub Actions project. You do **not** need
to upload the website, Next.js app, Sanity Studio, old newsroom batches, images, or
local environment files. It talks to Gemini and Sanity over their APIs.

Manual runs default to **the latest news (one article) + dry-run**. No schedule is enabled
automatically, and the newsroom never publishes anything itself: every article it
writes is a Sanity draft that stays off the website until an editor approves it
(see [Approving articles](#approving-articles)). The original website folder has not
been changed by this standalone extraction. Use this repository as your automation
source going forward.

## Create your separate GitHub repository

1. Create a new repository, for example `aaj-ka-sach-newsroom`. Private is a sensible
   choice for unpublished editorial working material; check your Actions allowance.
2. Upload the **contents of this folder to the repository root**, preserving paths.
   You can use GitHub's **Add file > Upload files** screen and drag in the files and
   folders. For an empty repository, use its **uploading an existing file** link.
3. Include `.github` and `.gitignore`; do not omit dot-prefixed names.
4. Commit the upload to your default branch (usually `main`). This guide does not
   create a repository, commit, or push anything on your behalf.
5. Check that the workflow is at `.github/workflows/newsroom.yml`, **not** at
   `aaj-ka-sach-newsroom/.github/workflows/newsroom.yml` inside an extra outer folder.

The upload contains these files only:

```text
.github/
  workflows/
    newsroom.yml
.gitignore
README.md
package.json
scripts/
  newsroom/
    core.mjs
    run.mjs
    editorial-prompt.md
    env.example
    feeds.json
    package.json
    package-lock.json
```

If you later install dependencies or run locally, do not upload `node_modules`,
`newsroom-output`, or `.env.newsroom`. Git ignores these, but manually uploading
files through a browser should not be treated as a substitute for checking them.

## Add the key and settings to THIS repository

Open **Settings > Secrets and variables > Actions** in the new automation repo.
Settings in your website repository are not automatically copied here.

Under **Secrets > New repository secret**:

| Name | Value |
| --- | --- |
| `GEMINI_API_KEY` | Your private Gemini API key from Google AI Studio |

Under **Variables > New repository variable**:

| Name | Value |
| --- | --- |
| `GEMINI_MODEL` | Exact supported free-tier text model ID from your AI Studio project, without `models/` |
| `SANITY_PROJECT_ID` | `g1o8uwxq` |
| `SANITY_DATASET` | `production` |
| `NEWSROOM_ENABLED` | `true` |
| `NEWSROOM_PUBLISH` | `true` |
| `NEWSROOM_REQUEST_INTERVAL_MS` | `15000` (optional) |

No Sanity write token is needed for your first preview. The production dataset is
expected to allow public reads for duplicate checks. A private dataset requires a
separate read-token configuration; the dry-run workflow does not receive the write token.

Use a Gemini text model supporting `generateContent` and JSON responses. Check its
actual free-tier request and token quotas in AI Studio. The example environment file
contains placeholders, not a working key or model. Never post your key in chat,
issues, screenshots, or source code, and never prefix it with `NEXT_PUBLIC_`.

## First run: write ONE article, publish NOTHING

1. Open **Actions > Hourly Hindi newsroom > Run workflow**.
2. Select these inputs:

   | Input | Choose |
   | --- | --- |
   | Branch | Your default branch, usually `main` |
   | mode | `dry-run` |
   | article_count | `1` |
   | category | `up`, or your preferred category |

3. Click **Run workflow** and open that run to watch progress.
4. Read the summary after completion. Download the `newsroom-...` artifact under
   **Artifacts** on the run summary page.
5. Open `documents.json` for the generated articles, as proposed Sanity documents (not
   ready-to-import files). `report.md` and `report.json` have the headlines, checks and
   warnings. Nothing a run leaves behind lists its sources (see below).

The one-article run generates only the selected category and normally makes one
Gemini generation request. It may retry transient API errors, so it is not a promise
of exactly one billable/quota-counted request. It also fetches source articles.
Dry-run consumes API quota but creates no posts. If no suitable supported story
exists, it fails rather than inventing one.

## Text only, no photos

Articles are text only. The newsroom does not search for, download or upload a
photo, and posts are created without `mainImage`. Photos matched to a story by
keyword were too often of the wrong subject, so photo selection was removed. It
never calls an AI image API, renders headline cards, or adds a title/date/branding
overlay. Content, source, date and duplication checks still apply.

Dry-run makes no Sanity writes. Publish mode generates fresh articles and writes
them as drafts; it does not promote an older reviewed artifact. Posts already
written that IST day are never modified.

No new secret, paid API or workflow edit is required. Old headline-card/font files
can remain; the runner no longer imports or uses them.

If the response has malformed block objects, the wrong paragraph/subheading
structure, or an out-of-range body length, the runner prints the offending block
requirement or actual counts and allows **one format/length correction request per
category in total**, not one per error type. Length diagnostics count Unicode
characters. The body needs 1,500-2,900 characters; nothing is appended to it. This
correction consumes additional Gemini quota and uses the same request pacing. The
corrected article must pass every original validation rule. It does not retry
missing-story, evidence, or other validation failures as format/length corrections.
Any remaining validation failure stops that category; the runner never loops indefinitely.
The final category failure is printed in the Actions log as well as the report.

After uploading code fixes to GitHub, start a **new run** using **Actions > Daily
Hindi newsroom > Run workflow** on `main`. Do not use **Re-run jobs** on an old run
to test new code, since that repeats the old run's commit.

Categories: `up` (Uttar Pradesh), `uk` (Uttarakhand), `delhi`, `world`, `dharma`,
`business`, `sports`, `others`, `lifestyle`. National/international fallback
sources may be used when appropriate local coverage is unavailable.

## If Gemini fails: run the connection check

The independent [Gemini API check workflow](./.github/workflows/gemini-check.yml)
sends at most one small JSON request using the same repository secret and model
variable. It never fetches news, touches Sanity, retries, or prints the API key.
This request can consume Gemini quota; a successful result does not guarantee
that a much larger news request will succeed or fit free-tier limits.

If your repository already has the original upload, add just this new workflow
file to `.github/workflows/gemini-check.yml` on your default branch. You do not need
to replace the existing newsroom workflow or upload the whole project again.

Open **Actions > Gemini API check > Run workflow**. After completion, open the
run summary or **Check Gemini with one small request** log. Share the diagnostic
`httpStatus`, `apiStatus`, `message`, and `finishReason` if present. The message is
bounded and the configured key is redacted; raw API bodies are not printed.

- **Passed:** retry a one-article dry-run.
- **503:** the small request is also unavailable; examine the API message, wait,
  or test another model after confirming its free-tier access in your project.
- **429:** inspect the project's actual model quota instead of repeatedly rerunning.
- **400/401/403/404:** read the API message for key, restrictions, model, or request
  compatibility issues. A status alone does not identify every possible cause.
- **HTTP 200 but failed:** the service responded but did not complete valid JSON;
  inspect `finishReason` before attributing it to service overload.

## Later: write one article for approval

Only after reviewing the preview and accepting automated generation:

1. Create a dedicated Sanity project API token with the minimum permissions available
   for writing posts. Do not reuse a personal CLI session token.
2. Add it to this repository's **Secrets** as `SANITY_API_TOKEN`.
3. Run the same workflow with `mode=publish`, `article_count=1`, and your category.

**Publish mode writes to Sanity, but it does not put anything on the website.** Each
article is saved as an unpublished draft with editorial status **⏳ In review —
waiting for the desk**, and readers see it only after an editor approves it (see
[Approving articles](#approving-articles)). Publish mode generates a fresh article;
it does not promote the exact article from a previous dry-run.

One-article runs use IDs such as `drafts.newsroom-test-YYYY-MM-DD-up-1`. Each IST
day/category has one such slot: once it is written, reruns report on it rather than
creating another. These IDs do not collide with the hourly or 18-article IDs.
Recently used sources (by their anonymous IDs) and exact headlines, including those of
drafts still waiting for approval, are also checked, but semantic duplicates are not
guaranteed to be detected.

The `NEWSROOM_ENABLED` and `NEWSROOM_PUBLISH` variables control scheduled runs only;
they do **not** override a manually selected publish mode. Restrict repository write
access to trusted collaborators. GitHub concurrency is scoped to a repository:
disable the old website repository's newsroom schedule if it was ever enabled.
Do not run both repositories or local and GitHub publishers at the same time.

## Approving articles

Approve posts in the Studio built into the website, at `/studio` on the site's own
address. The separately hosted `aapkasach.sanity.studio` still runs an old schema;
do not use it for approvals.

1. Open **🗞️ Newsroom > ⏳ Awaiting review**. Newsroom drafts are listed there.
2. Open a post and check its facts, headline and category. The run's `report.md`
   lists each article's source links. Edit anything that needs it; you can also add
   a photo.
3. Set **Editorial status** to **✅ Approved — live on the website**. This needs an
   administrator, editor or developer account.
4. Click **Publish**.

The website shows only approved posts. If you click **Publish** without step 3, the
post stays hidden and remains under **⏳ Awaiting review**: set the status and
publish again.

To reject a story, set its status to **🗄️ Archived — pulled from the website**, or
delete it.

Worth knowing:

- **Published at** is when the newsroom wrote the draft, not when it was approved.
  The homepage is ordered by this date, so update it when approving late if the
  story should appear as new.
- Drafts in review and archived ones count as recent posts: for 14 days the
  newsroom will not reuse their sources or headlines. Deleting a draft frees them,
  so the same story may be written again while it is still in the news feeds;
  archive it instead to keep it out.
- Once a day's batch is written, later runs that day only report how many of its
  posts are published and how many are still drafts. They do not replace rejected
  stories or top the batch up. If every post of the day is deleted, a new run
  writes a fresh batch.
- A dry-run has no Sanity token and cannot see drafts, so it may pick stories
  already waiting for approval. It still writes nothing.

## Every hour in office hours: the latest news

Since 2 Jan 2027 the newsroom writes from 9 AM to 6 PM India time: a run at 5 past each
hour, 9:05 to 18:05, ten a day. Each writes the latest news: one article from every
category that has a story from the last six hours, up to nine an hour. A category with
nothing fresh sits the hour out; none is required. Nothing is written overnight, which
spares Gemini and Sanity requests.

- The runs are started by a cron-job.org job (see "The hourly trigger" below). GitHub's
  own schedule started runs hours late or not at all, so the workflow has none.
- `NEWSROOM_HOURS` (repository variable, default `9-18`) is the window in India hours,
  both included. An hourly run started outside it, such as a stray trigger, stops before
  reading or writing anything. Manual 1- and 18-article runs ignore it.
- Every category's feeds are read, the feeds only (about 15 seconds).
- Categories are written in order: the one whose last post on the site (newsroom or
  hand-written, draft or published) is oldest goes first. When Gemini's quota runs out
  partway through an hour, the longest-waiting categories have already been served.
- Each category fetches three source articles, and Gemini is asked once for one article.
  A category whose article fails the checks is skipped for the hour.
- Drafts are named `newsroom-YYYY-MM-DD-hHH-<category>-1`, with the India hour. An hour
  writes each category once, however often the workflow is started; a later run in the
  same hour adds only categories the hour has not had yet, up to the hourly cap.

Set the repository variable `NEWSROOM_LATEST_COUNT` to a number from `1` to `9` to cap
the articles an hour (default `9`). Each article is at least one Gemini request: ten hours
of nine is up to 90 articles and over 90 requests a day.

### The hourly trigger

A cron-job.org job sends `POST https://api.github.com/repos/Vedant285/aaj-ka-sach-newsroom/actions/workflows/newsroom.yml/dispatches`
with the body `{"ref":"main","inputs":{"mode":"publish","article_count":"latest"}}`,
the headers `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`,
`Content-Type: application/json` and `Authorization: Bearer <key>`, on the schedule
`5 9-18 * * *` in the Asia/Kolkata time zone. The key is a fine-grained personal access
token limited to this repository, with Actions read and write, expiring 31 Dec 2027.
Renew it then, or the runs stop.

An hour that writes nothing is a normal outcome, and the run succeeds: no fresh readable
story, nothing passing the checks, Gemini's quota used up, or Gemini not answering. If
Gemini stops partway, the articles already generated are still written. The run's summary
says what happened. Only a real fault, such as Sanity refusing the request, fails the
run. For a manual run, `article_count=latest` (the default) does what the schedule does.

## Rewritten, not copied

Every article is checked against the source articles it was written from, and one that
fails is sent back to Gemini once with the problem spelled out, then dropped if it still
fails (`originalityErrors` in `core.mjs`):

- The headline may share at most 3 words in a row with any source headline.
- At most 6% of the body's words may sit in runs of 7 or more words copied from a source.
  The error quotes the copied passages so the rewrite can replace them.
- The text may not say the story came from the media: मीडिया रिपोर्ट, रिपोर्ट्स के,
  खबरों के अनुसार, समाचार एजेंसी, अखबार, समाचार पत्र, news channels, सूत्रों के हवाले or
  प्राप्त रिपोर्ट. Attributing a fact to the police, a ministry or an official is fine.

On 1 Jan 2027, before these checks, 36 of one day's 45 drafts copied more than that from
their sources (up to 96%), and 19 headlines followed a source's. Stricter checks mean more
correction requests, so more Gemini quota per article.

## The full batch (manual only)

For a manual full run, select `article_count=18`.
The category dropdown is ignored: the script asks for two articles in each of the
nine categories. Articles that still fail validation after their one correction are
dropped, so a batch can be smaller than 18; it is written as long as at least one
article passes.

The hourly runs are dispatches sent by the cron-job.org job above, in publish mode: each
hour's articles are written to Sanity as drafts awaiting approval, and nothing reaches the
website until an editor approves each one. To pause the newsroom, disable that job, or the
workflow in GitHub's Actions tab. `NEWSROOM_ENABLED` and `NEWSROOM_PUBLISH` governed only
GitHub's own schedule, which the workflow no longer has.

Free Gemini quota does not guarantee capacity for a full batch. GitHub
Actions usage allowances are separate from API quotas. Your Windows computer does
not need to stay on: the workflow uses a GitHub-hosted Ubuntu runner.

## Two sites, different news

Aaj Ka Sach and TV10 India run this same newsroom on the same feeds. Left alone they
pick the same stories: in the 14 days to 17 Oct 2026, 69 pairs of posts, one on each
site, were written from the same source article. Two rules keep them apart.

- **Each source article belongs to one site.** A source's ID is a hash of its address,
  with tracking tags removed. IDs starting `0`-`7` belong to Aaj Ka Sach, `8`-`f` to
  TV10 India. Both sites read every feed, but each fetches and writes from its own half
  only, so the two never write from the same article. The rule (`sourceSite` in
  `core.mjs`) must stay identical in both repositories, and a test in each pins it.
- **Each site checks the other's headlines.** Before writing, the runner reads TV10
  India's posts from the last 14 days from its public Sanity CDN (project `uh81euwc`).
  This is a plain read: no token is sent, and nothing is ever written there. The newest
  60 of its headlines join this site's own in `alreadyUsed`, so the model is told not to
  retell them, and a generated headline too close to one of them is dropped with a
  warning. Its source IDs count as used. `report.md` says how many of its posts were
  checked. If the read fails, the run carries on with a warning; the split still holds.

What this cannot catch: the public CDN shows published posts only, so drafts still
waiting for approval on the other site are invisible. Both sites can therefore write
same-day drafts about one event from two outlets' reports. Check the other site before
approving a story that looks familiar.

The split works only once both repositories run it, so upload the update to both.
Each site now has half as many candidate stories per feed, which is why the feed list
below was widened. If a category is left with a single usable source, the runner asks
for one article instead of two and says so in the report.

## Where the stories come from

[`feeds.json`](./scripts/newsroom/feeds.json) lists 54 feeds from nine publishers. TV10
India's copy is the same except that it calls the `others` category `national`.

| Category | Publishers |
| --- | --- |
| `up` | Dainik Bhaskar, Amar Ujala, TV9 Bharatvarsh, India TV, ABP Live |
| `uk` | Dainik Bhaskar (its Uttarakhand section page, as it has no feed), Amar Ujala, TV9 Bharatvarsh |
| `delhi` | ABP Live (two feeds), Dainik Bhaskar, TV9 Bharatvarsh, India TV |
| `world` | Dainik Bhaskar, BBC News (English), TV9 Bharatvarsh, India TV, ABP Live, Prabhat Khabar, Moneycontrol Hindi |
| `dharma` | ABP Live, Amar Ujala, TV9 Bharatvarsh, Prabhat Khabar, India TV |
| `business` | Dainik Bhaskar, ABP Live, TV9 Bharatvarsh, India TV, Moneycontrol Hindi, Prabhat Khabar |
| `sports` | Dainik Bhaskar, BBC Sport (English), TV9 Bharatvarsh, India TV, ABP Live, Prabhat Khabar, Moneycontrol Hindi |
| `others` | Dainik Bhaskar, ABP Live (two feeds), TV9 Bharatvarsh, India TV, Prabhat Khabar, BBC Hindi, Moneycontrol Hindi, Times Now Navbharat |
| `lifestyle` | ABP Live (two feeds), TV9 Bharatvarsh, India TV (two feeds), Prabhat Khabar (two feeds) |

**robots.txt is obeyed.** Before a feed or an article is fetched, the runner reads that
site's `robots.txt` (once per site per run) and skips anything it closes, following
the standard search engines use (RFC 9309). TV9, for example, closes every address
containing `/astrology/` and Prabhat Khabar every address with a query string, and
nothing stops their own feeds linking to such pages. The newsroom names itself as
`AajKaSachNewsroom/1.0`, so a site can address it by that name. A site with no
`robots.txt` closes nothing; a site whose file cannot be read (a server error or a
timeout) is skipped for that run, and the report shows a `Feed …` warning.

Bhaskar, BBC and Moneycontrol close their sites to named AI crawlers, GPTBot and
Google-Extended among them. Those rules name other crawlers, not this newsroom, so
they do not apply to it; whether to keep using those publishers is an editorial call.

Hindi outlets left out, as checked on 17 Oct 2026 with the newsroom's own name:

| Outlet | Why |
| --- | --- |
| Live Hindustan | Its feed server's `robots.txt` closes everything (`Disallow: /`). |
| Oneindia Hindi | `robots.txt` closes everything, and the site refuses the newsroom (HTTP 403). |
| Patrika | `robots.txt` closes `*/blog/*`, and every Patrika feed is under it. |
| ETV Bharat | `robots.txt` closes its Hindi news sections. |
| News18 Hindi, NDTV India | They refuse the newsroom (HTTP 403). |
| Dainik Jagran, Navbharat Times | Their feeds are gone or empty. |
| Zee News, Zee Business, Punjab Kesari, Webdunia | No usable feed. |
| Jansatta | Its feeds carry XML `DOCTYPE` declarations, which the feed reader refuses for safety. |
| DW Hindi | Feed empty. |
| Aaj Tak | Only a home feed, mostly videos and horoscopes. |
| Amar Ujala Delhi | Behind a paywall. Amar Ujala's other feeds are used. |

Duplicate feeds were left out too. ABP Live's `lifestyle/religion`, `health` and
`photo-gallery/lifestyle` feeds carry exactly the items of its `religion`,
`lifestyle/health` and `lifestyle` feeds (the last was in the old list and has been
removed), and every item in BBC Hindi's international feed is also in its main feed.

## Optional Windows PowerShell usage

You do not need to install anything locally to use the GitHub workflow. To run on
Windows, install Node.js 24 (minimum 22.12) and open PowerShell in this folder:

```powershell
npm.cmd run newsroom:install
Copy-Item scripts/newsroom/env.example .env.newsroom
notepad .env.newsroom
```

Fill in the key and model. Keep `NEWSROOM_ARTICLE_COUNT=1` and choose a
`NEWSROOM_CATEGORY`. Do not overwrite an existing environment file on later setup runs.

```powershell
npm.cmd run newsroom:check
npm.cmd run newsroom:dry-run
```

The configuration check is offline; it does not verify credentials, quotas, or API
availability. Local output is saved under `newsroom-output`. An explicitly requested
`npm.cmd run newsroom:publish` writes drafts awaiting approval, using the configured
count/category. Using `npm.cmd` avoids PowerShell execution-policy issues with `npm.ps1`.

## Safeguards and limitations

- Fresh, dated RSS entries and extracted article text are supplied to Gemini.
  Sources are untrusted data, not instructions. No shell tools or search-grounding
  tools are exposed to the model; endpoint and source hosts are allowlisted. Every
  feed and article is checked against its site's `robots.txt` before it is fetched.
- Validate article counts, Hindi text, paragraph/subhead structure, body length,
  slugs/tags, source references, and exact evidence excerpts. Evidence proves text
  was supplied, not that every generated claim is correct. Review factual accuracy,
  positivity and originality yourself.
- No trace of the sources is kept (since 1 Jan 2027). A story stores only its batch day
  and `newsroom.sourceIds`, one-way hashes of the source URLs that stop a later run
  reusing a source. Source URLs, headlines and evidence quotes are checked during the
  run and then discarded, and run reports and summaries list none.
- Each story also carries an SEO description: the summary under the headline in
  Google and in WhatsApp and Facebook previews. One over the site's 160-character
  limit, with Latin letters or an outlet credit, or repeating the headline, is left
  out rather than costing the story, and the website uses the opening lines instead.
  The report's verification counts how many stories have one.
- Text only: no photo is searched for, downloaded or uploaded, and no AI image or
  headline card is generated in its place.
- Never publish. The runner writes only `drafts.` documents with status `in-review`
  and refuses any other ID. It cannot change or publish an existing post; an editor
  approves each article in the Studio.
- Every category is generated and validated before anything is written to Sanity.
  A single transaction uses `createIfNotExists`; uncertain writes are checked by
  reading the drafts back rather than blindly retried. A failed write cannot leave
  a partial batch.
- Existing daily IDs, source reuse, headline duplicates, dates, bylines, priority
  and counts are checked, and the written drafts are verified. The website is not
  checked: nothing appears there until an editor approves it.
- No global unpinning, website builds/deployments, git commits/pushes, or original
  PowerShell prompt execution. This project does not contain the website's code.
- Reports are retained in GitHub for seven days. No full source-page HTML, API keys,
  or complete Gemini HTTP responses are saved. Treat reports as editorial working material.

The [feed list](./scripts/newsroom/feeds.json),
[editorial instructions](./scripts/newsroom/editorial-prompt.md), and
[workflow](./.github/workflows/newsroom.yml) are editable. If you add a feed on a new
host, add its trusted domain to `SOURCE_DOMAINS` in [core.mjs](./scripts/newsroom/core.mjs);
a test fails until you do. Add the feed to TV10 India's `feeds.json` as well: each site
writes from only its half of a feed, so a feed that only one site reads leaves the other
half unused. Unsupported, blocked, stale, or short sources are skipped with diagnostics.

Official references: [GitHub file uploads](https://docs.github.com/en/repositories/working-with-files/managing-files/adding-a-file-to-a-repository),
[manual workflows](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow),
[Gemini API](https://ai.google.dev/api/generate-content), and
[Gemini quotas](https://ai.google.dev/gemini-api/docs/rate-limits).
