import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  ArticleCopyError, ArticleEvidenceError, ArticleLengthError, ArticleStructureError, ArticleValidationError, CATEGORIES, COPY_RUN, HEADLINE_RUN, SISTER, SITE, batchPlan, batchSummary, canonicalSource,
  characterCount, collectSources, copiedPassages, feedItems, fetchSources, freshestFirst, hash, hourInIndia, interleaveByRank, latestCategories, latestPlan, makeDocument, parseIndex, parseRobots, portableText, postIds, quoteMatches, robotsAllowed,
  robotsAllows, seoDescription, sharedRun, similarTitle, sourceSite, validateArticleCandidates, validateArticles, verifyPosts,
} from './core.mjs';

// Offline only: no network, no credentials. Run with `npm test`.

const feeds = JSON.parse(await readFile(new URL('./feeds.json', import.meta.url), 'utf8'));

test('editorial prompt advertises the same ceiling the validator enforces', async () => {
  const prompt = await readFile(new URL('./editorial-prompt.md', import.meta.url), 'utf8');
  assert.match(prompt, /1,500-2,900 Unicode characters/);
  assert.match(prompt, /never more than 160/);
  // The rewriting rules the model is told are the ones originalityErrors measures.
  assert.ok(prompt.includes(`At most ${HEADLINE_RUN - 1} words in a row may match any source`));
  assert.ok(prompt.includes(`At most ${COPY_RUN - 1} words in a row may match a source's text`));
});

test('similarTitle catches reworded repeats without flagging unrelated news', () => {
  assert.ok(similarTitle(
    'गोवा में विशेष गहन पुनरीक्षण के तहत छूटे हुए मतदाताओं के नामों को जोड़ने की प्रक्रिया हुई आसान',
    'गोवा में छूटे हुए मतदाताओं के नामों को जोड़ने की प्रक्रिया आसान हुई',
  ));
  assert.ok(similarTitle('नासा के टेलीस्कोप ने नए ग्रह की खोज की', 'नासा के टेलीस्कोप ने नए ग्रह की खोज की'));
  assert.ok(!similarTitle('बिना फ्रिज के गूंथे हुए आटे को सुरक्षित रखने के पारंपरिक तरीके', 'भारतीय टीम ने सीरीज जीतकर रचा नया कीर्तिमान'));
  // Shared function words alone must never trip it.
  assert.ok(!similarTitle('उत्तर प्रदेश में नई सड़क परियोजना को मंजूरी मिली', 'उत्तराखंड में पर्यटन को बढ़ावा देने की नई योजना शुरू'));
});

const paragraph = 'क'.repeat(400);
let counter = 0;
const article = (category) => ({
  category, title: `${category} शीर्षक ${++counter}`, slug: `slug-${category}-${counter}`, district: '',
  tags: ['अ', 'ब', 'स'], sourceIds: [`${category}${String(counter).padStart(23, '0')}`], evidence: [], sources: [],
  blocks: [{ type: 'paragraph', text: paragraph }, { type: 'heading', text: 'उपशीर्षक' }, { type: 'paragraph', text: paragraph },
    { type: 'paragraph', text: paragraph }, { type: 'heading', text: 'दूसरा' }, { type: 'paragraph', text: paragraph }],
});

// Mirrors the per-category slot counter in run.mjs, which is the whole point of the test.
function buildBatch(perCategory = {}) {
  const plan = batchPlan(18);
  const slots = new Map();
  // Pinned to the batch day: verifyPosts requires publishedAt to fall on that IST day, so
  // a live clock passed only on 1 October and failed every day after.
  const now = new Date('2026-10-01T06:00:00Z');
  return CATEGORIES
    .flatMap((category) => Array.from({ length: perCategory[category] ?? 2 }, () => article(category)))
    .map((item, index) => {
      const slot = (slots.get(item.category) ?? 0) + 1;
      slots.set(item.category, slot);
      return makeDocument(item, index, '2026-10-01', now, plan, slot);
    });
}

test('a short category does not shift every later article onto the wrong id', () => {
  const plan = batchPlan(18);
  const documents = buildBatch({ delhi: 1, lifestyle: 1 });
  assert.equal(documents.length, 16);
  const ids = documents.map((document) => document._id);
  assert.deepEqual(ids.filter((id) => id.includes('-delhi-')), ['drafts.newsroom-2026-10-01-delhi-1']);
  assert.deepEqual(ids.filter((id) => id.includes('-sports-')), ['drafts.newsroom-2026-10-01-sports-1', 'drafts.newsroom-2026-10-01-sports-2']);
  assert.equal(new Set(ids).size, ids.length);
  const verification = verifyPosts(documents, '2026-10-01', plan);
  assert.equal(verification.count, 16);
  assert.equal(verification.shortfall, 2);
  assert.equal(verification.perCategory.delhi, 1);
});

test('a full batch still verifies, and a batch below the minimum is rejected', () => {
  const plan = batchPlan(18);
  assert.equal(plan.minimum, 1);
  assert.equal(verifyPosts(buildBatch(), '2026-10-01', plan).shortfall, 0);
  assert.equal(verifyPosts(buildBatch().slice(0, 1), '2026-10-01', plan).count, 1);
  assert.equal(verifyPosts(buildBatch().slice(0, 9), '2026-10-01', plan).count, 9);
  assert.throws(() => verifyPosts([], '2026-10-01', plan), /1-18 distinct batch post/);
});

test('every post is written as a draft waiting for an editor, never straight to the site', () => {
  const plan = batchPlan(18);
  const [document] = buildBatch();
  assert.equal(document._id, 'drafts.newsroom-2026-10-01-up-1');
  assert.equal(document.editorialStatus, 'in-review');
  // Verification refuses anything public or already approved: that is the editor's call.
  assert.throws(() => verifyPosts([{ ...document, _id: 'newsroom-2026-10-01-up-1' }], '2026-10-01', plan), /draft awaiting approval/);
  assert.throws(() => verifyPosts([{ ...document, editorialStatus: 'approved' }], '2026-10-01', plan), /draft awaiting approval/);
  assert.equal(verifyPosts([document], '2026-10-01', plan).awaitingApproval, 1);
});

test('a later run reports what editors did with the batch instead of failing on it', () => {
  const [approved, edited, waiting] = buildBatch();
  const published = (document) => ({ ...document, _id: document._id.slice('drafts.'.length), editorialStatus: 'approved' });
  // edited was approved and published, then reopened: its new draft sits beside it.
  const summary = batchSummary([published(approved), published(edited), edited, waiting]);
  assert.deepEqual(summary.posts.map((post) => post._id), ['newsroom-2026-10-01-up-1', 'newsroom-2026-10-01-up-2', 'drafts.newsroom-2026-10-01-uk-1']);
  assert.equal(summary.published, 2);
  assert.equal(summary.drafts, 1);
  assert.deepEqual(batchSummary([]), { posts: [], published: 0, drafts: 0 });
});

test('daily batches cover nine categories and exclude mystery', () => {
  assert.deepEqual(CATEGORIES, ['up', 'uk', 'delhi', 'world', 'dharma', 'business', 'sports', 'others', 'lifestyle']);
  assert.equal(batchPlan().count, 18);
  assert.equal(batchPlan().minimum, 1);
  assert.equal(postIds('2026-10-02').length, 18);
  assert.ok(postIds('2026-10-02').every((id) => !id.includes('-mystery-')));
  assert.deepEqual(Object.keys(feeds).sort(), [...CATEGORIES].sort());
  assert.throws(() => batchPlan(20), /Article count must be 1 or 18/);
  assert.throws(() => batchPlan(1, 'mystery'), /Unknown newsroom category/);
});

test('the workflow is started from outside within news hours; manual runs can still choose 1 or 18', async () => {
  const workflow = await readFile(new URL('../../.github/workflows/newsroom.yml', import.meta.url), 'utf8');
  assert.match(workflow, /options:\s*\n\s*- latest\s*\n\s*- '1'\s*\n\s*- '18'/);
  assert.match(workflow, /inputs\.article_count \|\| 'latest'/);
  assert.match(workflow, /NEWSROOM_LATEST_COUNT: \$\{\{ vars\.NEWSROOM_LATEST_COUNT \|\| '9' \}\}/);
  assert.match(workflow, /NEWSROOM_HOURS: \$\{\{ vars\.NEWSROOM_HOURS \|\| '9-18' \}\}/);
  // GitHub's own schedule started runs hours late or not at all; cron-job.org starts it.
  assert.doesNotMatch(workflow, /^\s*schedule:/m);
  assert.doesNotMatch(workflow, /- mystery\b|article count is 20|Choose 20/);
});

test('an 18-article run takes two from every category, whatever category was picked', () => {
  // The dispatch form always sends a category, because the input is required. Only a
  // one-article run may use it: the full batch is two stories from each of the nine.
  for (const picked of CATEGORIES) {
    const ids = postIds('2026-10-02', batchPlan(18, picked));
    assert.equal(ids.length, 18);
    for (const category of CATEGORIES) {
      assert.deepEqual(ids.filter((id) => id.startsWith(`newsroom-2026-10-02-${category}-`)), [`newsroom-2026-10-02-${category}-1`, `newsroom-2026-10-02-${category}-2`]);
    }
  }
  assert.deepEqual(postIds('2026-10-02', batchPlan(1, 'sports')), ['newsroom-test-2026-10-02-sports-1']);
});

test('an hourly run writes under its own hour, one article per category at most', () => {
  const plan = latestPlan(9, '07');
  const ids = postIds('2026-12-30', plan);
  assert.deepEqual(ids, CATEGORIES.map((category) => `newsroom-2026-12-30-h07-${category}-1`));
  assert.equal(latestPlan(undefined, '07').count, CATEGORIES.length);
  // The next hour, and the old daily batch, never collide with this hour's IDs.
  assert.ok(!postIds('2026-12-30', latestPlan(9, '08')).some((id) => ids.includes(id)));
  assert.ok(!postIds('2026-12-30').some((id) => ids.includes(id)));
  for (const count of [0, 10, 1.5]) assert.throws(() => latestPlan(count, '07'), /Latest-news article count must be 1-9/);
  assert.throws(() => latestPlan(9, '24'), /Invalid IST hour/);
  assert.equal(hourInIndia(new Date('2026-12-30T18:45:00Z')), '00');
  assert.equal(hourInIndia(new Date('2026-12-30T06:00:00Z')), '11');
  // The drafts carry the hour; verification allows one per category, within the plan's cap.
  const now = new Date('2026-12-30T01:40:00Z');
  const uk = makeDocument(article('uk'), 0, '2026-12-30', now, plan, 1);
  const up = makeDocument(article('up'), 1, '2026-12-30', now, plan, 1);
  assert.equal(uk._id, 'drafts.newsroom-2026-12-30-h07-uk-1');
  assert.equal(uk.editorialStatus, 'in-review');
  assert.equal(verifyPosts([uk, up], '2026-12-30', plan).count, 2);
  const secondUk = makeDocument(article('uk'), 2, '2026-12-30', now, plan, 2);
  assert.throws(() => verifyPosts([uk, secondUk], '2026-12-30', plan), /at most 1 post\(s\) in uk/);
  assert.throws(() => verifyPosts([uk, up], '2026-12-30', latestPlan(1, '07')), /Expected 1-1 distinct batch post/);
});

test('each hour writes for every category with fresh news, the one waiting longest first', () => {
  const now = new Date('2026-12-30T10:00:00Z');
  const at = (hoursAgo) => new Date(now.getTime() - hoursAgo * 3_600_000).toISOString();
  const item = (hoursAgo) => ({ id: 'x', url: 'https://www.amarujala.com/x', title: 'x', publishedAt: hoursAgo === null ? null : at(hoursAgo) });
  const candidates = {
    up: [item(0.5), item(3)],
    sports: [item(2)],
    dharma: [item(5)],
    world: [item(20)],
    business: [],
    // A section index: no date until the article is fetched.
    uk: [item(null)],
  };
  const lastWritten = { up: at(1), sports: at(26), world: at(40), uk: at(30) };
  // dharma never had a story this fortnight, sports not since yesterday, up an hour ago.
  // world's newest is 20 hours old, uk's undated and business has nothing new: they sit
  // the hour out.
  assert.deepEqual(latestCategories(candidates, lastWritten, now), ['dharma', 'sports', 'up']);
  // Equally overdue: the fresher news goes first.
  assert.deepEqual(latestCategories({ delhi: [item(4)], lifestyle: [item(1)] }, {}, now), ['lifestyle', 'delhi']);
  assert.deepEqual(latestCategories({ up: [], world: [] }, {}, now), []);
});

test('an hourly category gives Gemini its newest stories, whichever feed they came from', () => {
  const item = (id, publishedAt) => ({ id, publishedAt });
  const perFeed = [
    [item('first-feed-newest', '2026-12-30T08:00:00.000Z'), item('first-feed-older', '2026-12-30T02:00:00.000Z')],
    [item('second-feed-newest', '2026-12-30T09:30:00.000Z')],
    // A section index's links: dated only when fetched, so they come last.
    [item('index-link', null)],
  ];
  assert.deepEqual(freshestFirst(perFeed).map((feed) => feed.map((source) => source.id)), [['second-feed-newest', 'first-feed-newest', 'first-feed-older', 'index-link']]);
});

test('reading a category\'s feeds fetches no article until that category is chosen', async (context) => {
  const now = new Date('2026-10-17T06:00:00Z');
  const stories = Array.from({ length: 8 }, (unused, n) => `https://hourly.abplive.com/news/offline-hourly-story-${n}`);
  const feed = `<?xml version="1.0"?><rss><channel>${stories.map((url, n) => `<item><title>खबर ${n}</title><link>${url}</link><pubDate>${new Date(now.getTime() - (n + 1) * 60_000).toUTCString()}</pubDate></item>`).join('')}</channel></rss>`;
  const fetched = [];
  context.mock.method(globalThis, 'fetch', async (url) => {
    const { pathname, href } = new URL(url);
    fetched.push(href);
    if (pathname === '/robots.txt') return new Response('User-agent: *\nDisallow:\n');
    if (href === 'https://hourly.abplive.com/feed') return new Response(feed);
    if (stories.includes(href)) return new Response(`<html><body><article><p>${'क'.repeat(1300)}</p></article></body></html>`);
    return new Response('Not found', { status: 404 });
  });
  const warnings = [];
  const mine = stories.filter((url) => sourceSite(hash(url)) === SITE);
  const perFeed = await feedItems(['https://hourly.abplive.com/feed'], now, warnings);
  assert.deepEqual(perFeed.flat().map((item) => item.url), mine);
  assert.ok(perFeed.flat().every((item) => item.publishedAt && !('text' in item)));
  assert.deepEqual(fetched, ['https://hourly.abplive.com/robots.txt', 'https://hourly.abplive.com/feed']);
  // An hourly run asks for three sources per category, and stops fetching at three.
  const sources = await fetchSources(perFeed, now, warnings, 3);
  assert.deepEqual(sources.map((source) => source.url), mine.slice(0, 3));
  assert.equal(fetched.length, 2 + Math.min(3, mine.length));
  assert.ok(sources.every((source) => source.text.length >= 1200));
  assert.deepEqual(warnings, []);
});

test('documents carry no photo and no outbound links', () => {
  const source = article('up');
  const document = makeDocument(source, 0, '2026-10-01', new Date(), batchPlan(18), 1);
  // Text only: keyword-matched Commons photos were too often of the wrong subject.
  assert.ok(!('mainImage' in document));
  assert.ok(!('image' in document.newsroom));
  // The body is exactly the model's blocks. Nothing is appended, so the length the
  // model was asked for is the length that reaches the page.
  assert.deepEqual(document.body, portableText(source));
  assert.deepEqual(document.body.map((block) => block.children[0].text), source.blocks.map((block) => block.text));
  assert.ok(document.body.every((block) => block.markDefs.length === 0));
});

test('a story keeps no trace of its sources, only the day and anonymous source IDs', () => {
  // Since 1 Jan 2027 nothing in a story says where it came from, not even in the Studio's
  // Inspect view. The hashed IDs are all a later run needs to avoid reusing a source.
  const sources = ['a', 'b'].map((id) => ({ id, url: `https://www.bhaskar.com/story-${id}`, title: 'मूल शीर्षक', publishedAt: null }));
  const evidence = [{ sourceId: 'a', quote: 'मूल लेख का उद्धरण' }, { sourceId: 'b', quote: 'दूसरा उद्धरण' }];
  const written = { ...article('up'), sources, evidence };
  const document = makeDocument(written, 0, '2026-10-01', new Date(), batchPlan(18), 1);
  assert.deepEqual(Object.keys(document.newsroom).sort(), ['batchSize', 'day', 'sourceIds']);
  assert.deepEqual(document.newsroom.sourceIds, written.sourceIds);
  const stored = JSON.stringify(document);
  for (const trace of ['bhaskar.com', 'मूल शीर्षक', 'मूल लेख का उद्धरण', 'दूसरा उद्धरण']) assert.ok(!stored.includes(trace), trace);
});

test('every category has at least one configured source and none is shared', () => {
  const seen = new Map();
  for (const category of CATEGORIES) {
    assert.ok(Array.isArray(feeds[category]) && feeds[category].length, `${category} has no feed`);
    for (const feed of feeds[category]) {
      const url = typeof feed === 'string' ? feed : feed.index;
      assert.ok(typeof url === 'string' && url.startsWith('https://'), `${category} has a malformed source entry`);
      // A host outside the publisher list is refused at fetch time, so the feed would be
      // skipped with a warning on every run instead of failing here.
      assert.doesNotThrow(() => canonicalSource(url), `${url} is not on a permitted publisher's site`);
      // An index entry without a link pattern would match every anchor on the page,
      // including the section nav, and feed the model navigation chrome as evidence.
      if (typeof feed !== 'string') assert.ok(feed.links, `${category} index entry has no links pattern`);
      // A feed shared by two categories guarantees overlapping pools, which is how
      // national stories ended up published under lifestyle.
      assert.ok(!seen.has(url), `${url} is shared by ${seen.get(url)} and ${category}`);
      seen.set(url, category);
    }
  }
});

test('a section index yields the source shape a feed does, deduplicated and host-checked', () => {
  // No publisher reachable from CI has an Uttarakhand feed, so uk is sourced from
  // Bhaskar's section index. The configured pattern must admit article URLs only: the
  // page also links the section itself, other states, and the same story twice.
  const index = feeds.uk.find((feed) => typeof feed !== 'string');
  const sources = parseIndex(`<html><body>
    <a href="/local/uttarakhand/dehradun/news/upl-final-2026-134567.html">UPL</a>
    <a href="/local/uttarakhand/dehradun/news/upl-final-2026-134567.html?type=video">वही खबर, वीडियो</a>
    <a href="/local/uttarakhand/">उत्तराखंड</a>
    <a href="/local/up/lucknow/news/kisan-134001.html">यूपी</a>
    <a href="https://www.bhaskar.com/local/uttarakhand/nainital/news/road-134777.html#top">नैनीताल</a>
    <a href="https://example.com/local/uttarakhand/x/news/y-1.html">कहीं और</a>
    <a>बिना लिंक</a></body></html>`, index.index, index.links);
  assert.deepEqual(sources.map((source) => source.url), [
    'https://www.bhaskar.com/local/uttarakhand/dehradun/news/upl-final-2026-134567.html',
    'https://www.bhaskar.com/local/uttarakhand/nainital/news/road-134777.html',
  ]);
  // The date and headline are unknown until the article is fetched; collectSources
  // reads them from the page and applies the 48-hour window there.
  assert.ok(sources.every((source) => source.publishedAt === null && source.title === ''));
  assert.equal(new Set(sources.map((source) => source.id)).size, 2);
});

test('a high-volume feed cannot starve a lower-volume feed on the same subject', () => {
  // BBC Sport publishes constantly; Bhaskar sports does not. A flat date sort gave BBC
  // every fetch slot, so a Hindi category was sourced entirely from English wire copy
  // and no Hindi evidence quote could ever be an exact substring of its source.
  const bbc = Array.from({ length: 40 }, (unused, index) => `bbc-${index}`);
  const bhaskar = ['bhaskar-0', 'bhaskar-1'];
  const ordered = interleaveByRank([bhaskar, bbc], 10);
  assert.equal(ordered.length, 10);
  // Feed order in feeds.json decides who leads within a rank: Bhaskar is listed first.
  assert.deepEqual(ordered.slice(0, 4), ['bhaskar-0', 'bbc-0', 'bhaskar-1', 'bbc-1']);
  assert.equal(ordered.filter((id) => id.startsWith('bhaskar')).length, 2);
  // An empty feed must not stall the round-robin or truncate the result.
  assert.deepEqual(interleaveByRank([[], bhaskar, []], 10), bhaskar);
  assert.deepEqual(interleaveByRank([], 10), []);
  assert.equal(interleaveByRank([bbc], 6).length, 6);
});

test('the two sites take fixed halves of every feed, the same halves in both repositories', () => {
  // TV10 India's copy of this test pins the same vectors. Were the hash or the split to
  // change in one repository alone, the two sites would start writing from the same
  // source articles again, so the halves are pinned here rather than recomputed.
  assert.equal(SITE, 'aajkasach');
  assert.deepEqual(SISTER, { site: 'tv10', name: 'TV10 India', project: 'uh81euwc', dataset: 'production' });
  assert.deepEqual(['0', '7', '8', 'f'].map((digit) => sourceSite(digit.padEnd(24, '0'))), ['aajkasach', 'aajkasach', 'tv10', 'tv10']);
  for (const [url, id, site] of [
    ['https://www.bhaskar.com/local/uttar-pradesh/lucknow/news/metro-corridor-approved-136001.html', 'e436c177309dcf7e24ddce4c', 'tv10'],
    ['https://www.bhaskar.com/local/uttar-pradesh/lucknow/news/metro-corridor-approved-136002.html', '72d2d12ca268d75af7aded26', 'aajkasach'],
    ['https://www.amarujala.com/uttarakhand/dehradun/science-festival-2026-10-09', 'a5ae1726084a2c8e4be6417c', 'tv10'],
    ['https://www.amarujala.com/uttarakhand/dehradun/science-festival-2026-10-10', '294033879a0cedef34bb7fa9', 'aajkasach'],
    ['https://www.abplive.com/lifestyle/diwali-sweets-at-home-3012345', '37e24b3c4435e2295bd197c1', 'aajkasach'],
    ['https://www.abplive.com/lifestyle/diwali-sweets-at-home-3012346', 'bc103f2c6cfef26d53780e87', 'tv10'],
    ['https://www.bbc.com/sport/cricket/articles/c0000000001o', '1d294a655c405c2bfe5af136', 'aajkasach'],
    ['https://www.bbc.com/sport/cricket/articles/c0000000002o', 'a44e4e17681ebb59ddf4c282', 'tv10'],
  ]) {
    assert.equal(hash(canonicalSource(url)), id);
    // A tracking-tagged link to the same story lands on the same site.
    assert.equal(hash(canonicalSource(`${url}?utm_source=rss&utm_medium=feed#top`)), id);
    assert.equal(sourceSite(id), site);
  }
});

const robots = (text, path) => robotsAllows(parseRobots(text), `https://www.tv9hindi.com${path}`);

test('robots.txt is read as RFC 9309 reads it', () => {
  // The two rules that made the check necessary, as TV9 and Prabhat Khabar publish them.
  const tv9 = 'User-agent: *\nDisallow: */astrology/*\n';
  assert.equal(robots(tv9, '/religion/astrology/rashifal-17-october-2026-3534001.html'), false);
  assert.equal(robots(tv9, '/religion/navratri-kanya-pujan-vidhi-3534002.html'), true);
  const prabhatKhabar = 'User-agent: *\nDisallow: /*?*\n';
  assert.equal(robots(prabhatKhabar, '/national/story-123?ref=home'), false);
  assert.equal(robots(prabhatKhabar, '/national/story-123'), true);
  // The longest matching rule decides, Allow wins a tie, and a closing $ anchors the end.
  const nested = 'User-agent: *\nDisallow: /a\nAllow: /a/b\nDisallow: /a/b/c\nAllow: /x\nDisallow: /x\nDisallow: /*.pdf$\n';
  assert.deepEqual(['/a/z', '/a/b/z', '/a/b/c/z', '/x', '/files/a.pdf', '/files/a.pdf?download=1'].map((path) => robots(nested, path)), [false, true, false, true, false, true]);
  // Comments, letter case, CRLF line ends and a byte-order mark change nothing.
  assert.equal(robots('\uFEFFuser-AGENT: *   # everyone\r\nDISALLOW: /private/ # note\r\n', '/private/page'), false);
  // No group for this crawler and no * group: nothing is closed.
  assert.equal(robots('User-agent: OtherBot\nDisallow: /\n', '/news/page'), true);
});

test('a robots.txt group naming the newsroom replaces the * group instead of joining it', () => {
  const named = 'User-agent: *\nDisallow: /\n\nUser-agent: AajKaSachNewsroom\nAllow: /news/\nDisallow: /news/private/\n';
  assert.deepEqual(['/news/a', '/news/private/a', '/other'].map((path) => robots(named, path)), [true, false, true]);
  // The name matches with a version, in any letter case, and as one of several user-agent lines.
  assert.equal(robots('User-agent: aajkasachnewsroom/1.0\nDisallow: /\n', '/news/a'), false);
  const shared = 'User-agent: OtherBot\nUser-agent: AajKaSachNewsroom\nDisallow: /shared/\n\nUser-agent: *\nDisallow: /\n';
  assert.deepEqual(['/shared/a', '/elsewhere'].map((path) => robots(shared, path)), [false, true]);
  // An empty Disallow closes nothing but still ends the group, so the next user-agent line
  // opens a group of its own rather than lending its rules to this one.
  assert.equal(robots('User-agent: AajKaSachNewsroom\nDisallow:\nUser-agent: OtherBot\nDisallow: /\n', '/news/a'), true);
});

test('a site with no robots.txt closes nothing, and one whose file cannot be read closes everything', async (context) => {
  context.mock.method(globalThis, 'fetch', async (url) => {
    if (new URL(url).hostname === 'missing.amarujala.com') return new Response('Not found', { status: 404 });
    throw new TypeError('fetch failed');
  });
  assert.equal(await robotsAllowed('https://missing.amarujala.com/news/page.html'), true);
  await assert.rejects(() => robotsAllowed('https://down.amarujala.com/news/page.html'), /network failure or timeout; nothing on that site is fetched this run/);
});

test('a site fetches only its own half of a feed, and only what robots.txt leaves open', async (context) => {
  const now = new Date('2026-10-17T06:00:00Z');
  // Sixteen stories, newest first: eight in an open section, eight in one robots.txt
  // closes. Each site owns some of both.
  const stories = Array.from({ length: 16 }, (unused, n) => `https://split.abplive.com/${n < 8 ? 'news' : 'blocked'}/offline-test-story-${n}`);
  const feed = `<?xml version="1.0"?><rss><channel>${stories.map((url, n) => `<item><title>खबर ${n}</title><link>${url}</link><pubDate>${new Date(now.getTime() - (n + 1) * 60_000).toUTCString()}</pubDate></item>`).join('')}</channel></rss>`;
  const fetched = [];
  const agents = new Set();
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    const { hostname, pathname, href } = new URL(url);
    fetched.push(href);
    agents.add(options.headers['User-Agent']);
    if (pathname === '/robots.txt') return new Response(hostname.startsWith('closed.') ? 'User-agent: *\nDisallow: /rss/\n' : 'User-agent: *\nDisallow: /blocked/\n');
    if (href === 'https://split.abplive.com/feed') return new Response(feed);
    if (stories.includes(href)) return new Response(`<html><body><article><p>${'क'.repeat(1300)}</p></article></body></html>`);
    return new Response('Not found', { status: 404 });
  });
  const warnings = [];
  const sources = await collectSources(['https://closed.bhaskar.com/rss/feed.xml', 'https://split.abplive.com/feed'], now, warnings);
  const mine = stories.filter((url) => sourceSite(hash(url)) === SITE);
  const open = mine.filter((url) => url.includes('/news/'));
  assert.ok(open.length && open.length < mine.length && mine.length < stories.length, 'the fixture must cover both sites and both sections');
  assert.deepEqual(sources.map((source) => source.url), open);
  // Nothing of the other site's, and nothing behind the robots rule, was ever requested.
  assert.deepEqual(fetched.filter((url) => stories.includes(url)), open);
  assert.deepEqual(warnings, ['Feed closed.bhaskar.com: robots.txt does not allow this feed']);
  assert.deepEqual(fetched.filter((url) => url.startsWith('https://closed.')), ['https://closed.bhaskar.com/robots.txt']);
  assert.equal(fetched.filter((url) => url === 'https://split.abplive.com/robots.txt').length, 1);
  // Every request names the newsroom honestly; that name is the one robots.txt is read for.
  assert.deepEqual([...agents], ['AajKaSachNewsroom/1.0 (https://www.aajkasach.com)']);
});

const SOURCE_ID = 'abcdef0123456789abcdef01';
const SOURCE_TEXT = 'लखनऊ के किसानों ने इस वर्ष गेहूं की नई किस्म अपनाई है जिससे पैदावार में उल्लेखनीय वृद्धि दर्ज की गई है।';
const QUOTE = 'गेहूं की नई किस्म अपनाई है जिससे पैदावार में उल्लेखनीय वृद्धि';

const payloadFor = (quote) => ({
  articles: [{
    title: 'गेहूं की नई किस्म से किसानों की पैदावार बढ़ी',
    slug: 'wheat-variety-yield', district: '', tags: ['गेहूं', 'किसान', 'पैदावार'],
    sourceIds: [SOURCE_ID], evidence: [{ sourceId: SOURCE_ID, quote }],
    blocks: [{ type: 'paragraph', text: paragraph }, { type: 'heading', text: 'उपशीर्षक' },
      { type: 'paragraph', text: paragraph }, { type: 'paragraph', text: paragraph },
      { type: 'heading', text: 'दूसरा' }, { type: 'paragraph', text: paragraph }],
  }],
  skipped: [],
});
const SOURCE = [{ id: SOURCE_ID, url: 'https://www.amarujala.com/a', title: 'स', text: SOURCE_TEXT }];
const validatePayload = (payload) => validateArticles(payload, 'up', SOURCE, [], 1);
const validate = (quote) => validatePayload(payloadFor(quote));

test('one supported article is accepted when two were requested', () => {
  assert.equal(validateArticles(payloadFor(QUOTE), 'up', SOURCE, [], 2).length, 1);
  assert.throws(() => validateArticles({ articles: [] }, 'up', SOURCE), /need 1-2/);
  assert.throws(() => validateArticles({ articles: Array(3).fill(payloadFor(QUOTE).articles[0]) }, 'up', SOURCE), /need 1-2/);
});

test('length, Hindi and evidence errors are reported together', () => {
  const payload = payloadFor('This is not a verbatim quote from the source text.');
  payload.articles[0].title += ' NASA';
  payload.articles[0].blocks.forEach((block) => { block.text = 'छोटा पाठ'; });
  assert.throws(() => validatePayload(payload), (error) => {
    assert.ok(error instanceof ArticleValidationError);
    assert.ok(error.errors.some((item) => item instanceof ArticleLengthError));
    assert.ok(error.errors.some((item) => item instanceof ArticleStructureError));
    assert.ok(error.errors.some((item) => item instanceof ArticleEvidenceError));
    return true;
  });
});

test('a failed first article cannot discard a valid sibling or consume its source', () => {
  const invalid = payloadFor('This is not a verbatim quote from the source text.').articles[0];
  const valid = payloadFor(QUOTE).articles[0];
  const used = new Set();
  const result = validateArticleCandidates({ articles: [invalid, valid] }, 'up', SOURCE, used);
  assert.equal(result.articles.length, 1);
  assert.deepEqual(result.articles[0].evidence, valid.evidence);
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].index, 0);
  assert.equal(used.size, 0);
});

test('corrections cannot reuse accepted titles, slugs or sources', () => {
  const valid = payloadFor(QUOTE).articles[0];
  const retained = validatePayload({ articles: [valid] });
  const otherSource = { ...SOURCE[0], id: 'other-source' };
  for (const conflict of ['title', 'slug', 'sourceIds']) {
    const candidate = { ...structuredClone(valid), title: 'खेल प्रतियोगिता में खिलाड़ियों ने शानदार जीत दर्ज की', slug: 'sports-victory', sourceIds: [otherSource.id], evidence: [{ sourceId: otherSource.id, quote: QUOTE }] };
    candidate[conflict] = valid[conflict];
    if (conflict === 'sourceIds') candidate.evidence = valid.evidence;
    const result = validateArticleCandidates({ articles: [candidate] }, 'up', [...SOURCE, otherSource], [], 1, retained);
    assert.equal(result.articles.length, 1);
    assert.equal(result.failures.length, 1);
    assert.equal(result.articles[0].slug, valid.slug);
  }
});

test('malformed or overfull candidate envelopes are rejected', () => {
  for (const payload of [null, {}, { articles: 'bad' }, { articles: [1, 2, 3] }]) {
    assert.throws(() => validateArticleCandidates(payload, 'up', SOURCE), ArticleStructureError);
  }
  assert.deepEqual(validateArticleCandidates({ articles: [] }, 'up', SOURCE), { articles: [], failures: [] });
});

test('the 1500-2900 character boundaries remain strict', () => {
  for (const length of [1480, 1499, 1500, 2900, 2901, 3039]) {
    const payload = payloadFor(QUOTE);
    payload.articles[0].blocks = [
      { type: 'paragraph', text: 'क'.repeat(length - 8) },
      { type: 'heading', text: 'क' },
      ...Array.from({ length: 3 }, () => ({ type: 'paragraph', text: 'क' })),
    ];
    assert.equal(characterCount(payload.articles[0].blocks.map((block) => block.text).join('\n')), length);
    if (length < 1500 || length > 2900) assert.throws(() => validatePayload(payload), ArticleLengthError);
    else assert.equal(validatePayload(payload).length, 1);
  }
});

test('evidence must be a real quote, but re-wrapped whitespace is still a real quote', () => {
  assert.equal(validate(QUOTE)[0].sourceIds[0], SOURCE_ID);
  // The source text is whitespace-normalized on extraction, so a model that re-wraps
  // its excerpt is quoting correctly and must not lose the article over it.
  assert.ok(validate(`  ${QUOTE.replace(' ', '\n  ')}  `));
});

test('a paraphrased quote is rejected, and the rejection is retryable', () => {
  // Retryable matters as much as rejected: this failure arrived on the correction
  // attempt, where a plain Error killed the category outright.
  assert.throws(() => validate('गेहूं की एक नई किस्म से पैदावार में भारी वृद्धि हुई है'), ArticleEvidenceError);
  assert.throws(() => validate(QUOTE.slice(0, 12)), ArticleEvidenceError);
});

test('an SEO description is kept when it fits, and left out, never fatal, when it does not', () => {
  const description = 'लखनऊ के किसानों ने इस वर्ष गेहूं की नई किस्म अपनाई, जिससे पैदावार में उल्लेखनीय बढ़ोतरी दर्ज हुई।';
  const accepted = (value, title) => {
    const payload = payloadFor(QUOTE);
    if (title) payload.articles[0].title = title;
    payload.articles[0].seoDescription = value;
    return validatePayload(payload)[0];
  };
  assert.equal(accepted(` ${description.replace(' ', '\n  ')}  `).seoDescription, description);
  // Each of these costs only the description; the article itself is still accepted.
  for (const [value, title] of [[undefined], [42], ['छोटा सार'], ['क'.repeat(161)], [`${description} NASA`],
    [`दैनिक भास्कर के अनुसार ${description}`], [description, description]]) {
    assert.equal('seoDescription' in accepted(value, title), false, String(value));
  }
  assert.equal(seoDescription('क'.repeat(49)), undefined);
  assert.equal(seoDescription('क'.repeat(50)), 'क'.repeat(50));
  assert.equal(seoDescription('क'.repeat(160)), 'क'.repeat(160));

  const plan = batchPlan(1, 'up');
  const now = new Date('2026-10-01T06:00:00Z');
  const kept = makeDocument(accepted(description), 0, '2026-10-01', now, plan);
  const omitted = makeDocument(accepted('छोटा सार'), 0, '2026-10-01', now, plan);
  assert.equal(kept.seoDescription, description);
  assert.equal('seoDescription' in omitted, false);
  assert.equal(verifyPosts([kept], '2026-10-01', plan).seoDescriptions, 1);
  assert.equal(verifyPosts([omitted], '2026-10-01', plan).seoDescriptions, 0);
});

// ABP Live as extracted: an English kicker, Hindi sentences ended with "." rather than
// "।", straight double quotes, and a precomposed nukta letter (U+095D).
const ABP = {
  id: '0123456789abcdef01234567', url: 'https://www.abplive.com/a', title: 'दिल्ली में सीवर व्यवस्था पर 18,000 करोड़ रुपये खर्च होंगे',
  text: 'Delhi News: दिल्ली में सीवर व्यवस्था सुधारने के लिए 18,000 करोड़ रुपये की योजना तैयार की जा रही है. जल बोर्ड ने कहा कि पुरानी पाइपलाइनें ब\u095Dते दबाव को सह नहीं पा रही हैं. मंत्री ने कहा, "काम अगले साल शुरू होगा".',
};
const BBC = { id: 'fedcba9876543210fedcba98', url: 'https://www.bbc.co.uk/news/a', title: 'Aid to resume', text: 'The United Nations said on Friday that aid deliveries to the region would resume next week.' };
const citing = (source, ...evidence) => {
  const payload = payloadFor(QUOTE);
  Object.assign(payload.articles[0], { sourceIds: [source.id], evidence });
  return payload;
};
const rejects = (source, evidence, pattern) => assert.throws(
  () => validateArticles(citing(source, ...evidence), 'delhi', [source], [], 1),
  (error) => error instanceof ArticleEvidenceError && /not an exact quote/.test(error.message) && pattern.test(error.message),
);

test('a quote that ends a sentence the Hindi way still matches a source that uses "."', () => {
  // What a model writes when it copies across one of ABP's sentence ends. One TV10 run
  // lost five articles on ABP sources to evidence errors, each failing twice.
  const quote = 'करोड़ रुपये की योजना तैयार की जा रही है। जल बोर्ड ने कहा कि';
  assert.ok(!ABP.text.includes(quote));
  assert.deepEqual(validateArticles(citing(ABP, { sourceId: ABP.id, quote }), 'delhi', [ABP], [], 1)[0].evidence, [{ sourceId: ABP.id, quote }]);
});

test('invisible and typographic differences do not break a quote', () => {
  assert.ok(quoteMatches(ABP.text, 'मंत्री ने कहा, “काम अगले साल शुरू होगा”।'));
  assert.ok(quoteMatches(ABP.text, 'पुरानी पाइपलाइनें ब\u0922\u093Cते दबाव को सह नहीं पा रही हैं'));
  assert.ok(quoteMatches(ABP.text, 'सुधारने के लिए १८,००० करोड़ रुपये की योजना'));
  assert.ok(quoteMatches(ABP.text, 'जल बोर्ड ने कहा कि पुरानी पाइप\u200dलाइनें'));
  assert.ok(quoteMatches(BBC.text, 'the united nations said on Friday that aid deliveries'));
});

test('a quote must still be the source\'s own words, in order, and says where it is not', () => {
  rejects(ABP, [{ sourceId: ABP.id, quote: 'जल बोर्ड ने बताया कि पुरानी पाइपलाइनें बढ़ते दबाव को सह नहीं पा रही हैं' }],
    /follows the source for 3 of its 15 words, then has "बताया" where the source has "कहा"/);
  rejects(ABP, [{ sourceId: ABP.id, quote: 'मंत्री ने कहा, "काम अगले साल शुरू होगा" और बजट भी तय है' }],
    /follows the source for 8 of its 13 words, then has "और" where the supplied text ends/);
  rejects(BBC, [{ sourceId: BBC.id, quote: 'संयुक्त राष्ट्र ने शुक्रवार को कहा कि सहायता अगले सप्ताह फिर शुरू होगी' }],
    /first word "संयुक्त" does not appear in that source's text; evidence is never translated/);
  rejects(ABP, [{ sourceId: ABP.id, quote: ABP.title }], /quotes the headline/);
  rejects(ABP, [{ sourceId: ABP.id, quote: 'जल बोर्ड ने कहा' }], /the quote is 15 characters long/);
  rejects(ABP, [], /no evidence item names it/);
});

test('a quote of punctuation alone proves nothing', () => {
  // It folds to an empty string, and every source text contains the empty string.
  assert.equal(quoteMatches(ABP.text, '। '.repeat(20)), false);
  rejects(ABP, [{ sourceId: ABP.id, quote: '। '.repeat(20) }], /mostly punctuation/);
});

test('any matching quote proves a source, and only matching quotes are stored', () => {
  const reworded = { sourceId: ABP.id, quote: 'जल बोर्ड ने बताया कि पुरानी पाइपलाइनें बढ़ते दबाव को सह नहीं पा रही हैं' };
  const exact = { sourceId: ABP.id, quote: 'पुरानी पाइपलाइनें ब\u095Dते दबाव को सह नहीं पा रही हैं' };
  const uncited = { sourceId: BBC.id, quote: 'The United Nations said on Friday that aid deliveries' };
  const [article] = validateArticles(citing(ABP, reworded, exact, uncited), 'delhi', [ABP, BBC], [], 1);
  assert.deepEqual(article.evidence, [exact]);
});

const withParagraphs = (text) => {
  const payload = payloadFor(QUOTE);
  payload.articles[0].blocks = payload.articles[0].blocks.map((block) => (block.type === 'paragraph' ? { ...block, text } : block));
  return payload;
};

test('a short body is told how short it is, not just that it is short', () => {
  // Three CI runs died at 1283, 1403 and 1403 characters. "Revise toward 2100-2500"
  // never told a weak model the size of its deficit or that its paragraphs were
  // running at half length, so the one correction attempt was spent on a guess.
  let caught;
  try { validatePayload(withParagraphs('क'.repeat(270))); } catch (error) { caught = error; }
  assert.ok(caught instanceof ArticleLengthError, `expected ArticleLengthError, got ${caught}`);
  const body = Number(caught.message.match(/body=(\d+)/)[1]);
  assert.ok(body < 1500);
  assert.ok(caught.message.includes(`${1500 - body} characters below the floor`));
  assert.match(caught.message, /Your 4 paragraphs average 270 characters each and must be 410-470 each/);
  // The ceiling quoted to the author must be the one editorial-prompt.md advertises.
  assert.match(caught.message, /must be 1500-2900 characters/);
});

test('an over-long body is told how much to cut', () => {
  let caught;
  try { validatePayload(withParagraphs('क'.repeat(800))); } catch (error) { caught = error; }
  assert.ok(caught instanceof ArticleLengthError, `expected ArticleLengthError, got ${caught}`);
  const body = Number(caught.message.match(/body=(\d+)/)[1]);
  assert.ok(caught.message.includes(`It is ${body - 2900} characters over`));
  assert.match(caught.message, /keep all 4 of them/);
});

// A source with a real headline and text, for the rewriting checks.
const STORY = {
  id: 'abcdef0123456789abcdef02', url: 'https://www.amarujala.com/c',
  title: 'मसूरी में नए साल के जश्न के दौरान मालरोड बैरियर पर बड़ा विवाद',
  text: 'मसूरी में नए साल के जश्न के दौरान मालरोड पर लगे बैरियर को लेकर पर्यटकों और पुलिस के बीच तीखी बहस हुई। पुलिस अधिकारियों ने बताया कि भीड़ को नियंत्रित करने के लिए बैरियर लगाए गए थे और किसी को चोट नहीं आई।',
};
const STORY_QUOTE = 'मालरोड पर लगे बैरियर को लेकर पर्यटकों और पुलिस के बीच तीखी बहस हुई';
const storyPayload = ({ title = 'नववर्ष की रात पर्यटकों और पुलिस में तकरार, भीड़ संभालने के इंतजाम पर सवाल', paragraphs = [] } = {}) => {
  const payload = payloadFor(STORY_QUOTE);
  const article = payload.articles[0];
  Object.assign(article, { title, sourceIds: [STORY.id], evidence: [{ sourceId: STORY.id, quote: STORY_QUOTE }] });
  let index = 0;
  article.blocks = article.blocks.map((block) => (block.type === 'paragraph' ? { ...block, text: paragraphs[index++] ?? block.text } : block));
  return payload;
};
const validateStory = (payload) => validateArticles(payload, 'uk', [STORY], [], 1);

test('copying is measured in runs of seven words', () => {
  const source = 'एक दो तीन चार पांच छह सात आठ नौ दस';
  assert.equal(sharedRun('तीन चार पांच नया', source), 3);
  const { share, passages } = copiedPassages('शुरू एक दो तीन चार पांच छह सात अंत', source);
  assert.deepEqual(passages, ['एक दो तीन चार पांच छह सात']);
  assert.equal(Math.round(share * 9), 7);
  // Six words in a row is not yet a copied passage.
  assert.equal(copiedPassages('एक दो तीन चार पांच छह अलग', source).share, 0);
});

test('a headline that follows a source headline goes back to be rewritten', () => {
  assert.equal(validateStory(storyPayload()).length, 1);
  // A new headline on the same event may share its names, just not a run of four words.
  assert.equal(validateStory(storyPayload({ title: 'मालरोड पर बैरियर को लेकर पर्यटकों और पुलिस में बहस, मसूरी में नववर्ष की रात' })).length, 1);
  assert.throws(
    () => validateStory(storyPayload({ title: 'मसूरी में नए साल के जश्न के दौरान बड़ा विवाद' })),
    (error) => error instanceof ArticleCopyError && error.message.includes(`("${STORY.title}")`) && /at most 3 words in a row/.test(error.message),
  );
});

test('a body copied from a source goes back with the copied passages quoted', () => {
  const [first, second] = STORY.text.split('। ');
  const copied = storyPayload({ paragraphs: [`देहरादून: ${first}। ${'क'.repeat(300)}`, `${second} ${'क'.repeat(300)}`] });
  assert.throws(() => validateStory(copied), (error) => error instanceof ArticleCopyError
    && /\d+% of the body is copied word for word/.test(error.message)
    && error.message.includes('मालरोड पर लगे बैरियर')
    && /no more than 6 words in a row/.test(error.message));
});

test('a line saying the story came from the media goes back; officials are attributions', () => {
  const lead = (text) => storyPayload({ paragraphs: [`देहरादून: ${text} ${'क'.repeat(380)}`] });
  assert.throws(() => validateStory(lead('स्थानीय मीडिया रिपोर्ट के अनुसार हालात सामान्य हैं।')), (error) => error instanceof ArticleCopyError && error.message.includes('("मीडिया रिपोर्ट")'));
  for (const phrase of ['रिपोर्ट्स के मुताबिक', 'खबरों के अनुसार', 'अखबार में छपी खबर के बाद', 'सूत्रों के हवाले से', 'प्राप्त रिपोर्ट के अनुसार']) {
    assert.throws(() => validateStory(lead(`${phrase} हालात सामान्य हैं।`)), ArticleCopyError, phrase);
  }
  for (const fine of ['पुलिस के अनुसार हालात सामान्य हैं।', 'मौसम विभाग की रिपोर्ट के मुताबिक बारिश होगी।', 'सोशल मीडिया पर तस्वीरें साझा हुईं।']) {
    assert.equal(validateStory(lead(fine)).length, 1, fine);
  }
});
