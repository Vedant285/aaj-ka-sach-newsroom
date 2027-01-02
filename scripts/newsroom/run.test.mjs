import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configuration, generateValidatedCategory, keepFresh, lastWrittenByCategory, latestArticles, main, recentlyUsed, sanityClient, sisterPosts } from './run.mjs';
import { QuotaError, dayInIndia, hourInIndia } from './core.mjs';

const quote = 'This source text contains an exact excerpt used only in offline tests.';
const sources = [1, 2].map((index) => ({ id: `source-${index}`, text: quote }));
const paragraph = 'यह केवल परीक्षण का पाठ है। '.repeat(17);
const draft = (index) => ({
  title: index === 1 ? 'विद्यालय में नई पुस्तकालय सुविधा शुरू' : 'खेल प्रतियोगिता में खिलाड़ियों की शानदार जीत',
  seoDescription: `परीक्षण के लिए लिखा गया यह सार बताता है कि लेख ${index} में क्या हुआ, कहाँ हुआ और किसके लिए हुआ।`,
  slug: `test-article-${index}`, district: '', tags: ['शिक्षा', 'विकास', 'खेल'],
  sourceIds: [`source-${index}`], evidence: [{ sourceId: `source-${index}`, quote }],
  blocks: [{ type: 'paragraph', text: paragraph }, { type: 'heading', text: 'नई सुविधा' },
    ...Array.from({ length: 4 }, () => ({ type: 'paragraph', text: paragraph }))],
});
const invalidDraft = () => {
  const article = draft(2);
  article.blocks.forEach((block) => { block.text = 'छोटा पाठ'; });
  article.title += ' NASA';
  article.evidence[0].quote = 'This quote is not present anywhere in the supplied source.';
  return article;
};
const payload = (...articles) => ({ articles, skipped: [] });

async function exercise(context, responses, count = 2) {
  const requests = [];
  const warnings = [];
  let waits = 0;
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url).hostname, 'generativelanguage.googleapis.com');
    const body = JSON.parse(options.body);
    const request = JSON.parse(body.contents[0].parts[0].text);
    const schema = body.generationConfig.responseSchema;
    assert.equal(schema.properties.articles.maxItems, request.requestedArticleCount);
    assert.deepEqual(schema.properties.articles.items.properties.blocks.items.properties.type.enum, ['paragraph', 'heading', 'bullet']);
    assert.equal(schema.properties.articles.items.properties.blocks.items.properties.text.type, 'STRING');
    assert.equal(schema.properties.articles.items.properties.seoDescription.type, 'STRING');
    assert.ok(schema.properties.articles.items.required.includes('seoDescription'));
    // Posts are text only, so the model is never asked for photo search terms.
    assert.ok(!('imageQueries' in schema.properties.articles.items.properties) && !schema.properties.articles.items.required.includes('imageQueries'));
    requests.push(request);
    assert.ok(requests.length <= responses.length, 'Unexpected extra request');
    const response = responses[requests.length - 1];
    if (response instanceof Error) throw response;
    const text = typeof response === 'string' ? response : JSON.stringify(response);
    return new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] }), { headers: { 'content-type': 'application/json' } });
  });
  const articles = await generateValidatedCategory({
    config: { key: 'offline-test-key', model: 'offline-test-model' },
    prompt: 'Offline test', category: 'world', sources, count,
    beforeRequest: async () => { waits++; }, onWarning: async (warning) => { warnings.push(warning); },
  });
  assert.equal(waits, requests.length);
  return { articles, requests, warnings };
}

test('only failed drafts are corrected and all independent errors are included', async (context) => {
  const result = await exercise(context, [payload(draft(1), invalidDraft()), payload(draft(2))]);
  assert.equal(result.articles.length, 2);
  assert.equal(result.requests.length, 2);
  const correction = result.requests[1];
  assert.equal(correction.requestedArticleCount, 1);
  assert.equal(correction.correctionRequest.previousResponse.articles.length, 1);
  assert.equal(correction.correctionRequest.previousResponse.articles[0].slug, draft(2).slug);
  assert.match(correction.correctionRequest.validationError, /invalid article length/);
  assert.match(correction.correctionRequest.validationError, /Devanagari/);
  assert.match(correction.correctionRequest.validationError, /not an exact quote/);
  assert.ok(correction.alreadyUsed.includes(draft(1).title));
  assert.deepEqual(result.articles[0].blocks, draft(1).blocks);
  assert.deepEqual(result.articles[0].evidence, draft(1).evidence);
  assert.equal(result.articles[0].seoDescription, draft(1).seoDescription);
});

test('a failed correction retains the valid sibling without another content retry', async (context) => {
  const result = await exercise(context, [payload(draft(1), invalidDraft()), payload(invalidDraft())]);
  assert.equal(result.articles.length, 1);
  assert.equal(result.articles[0].slug, draft(1).slug);
  assert.equal(result.requests.length, 2);
  assert.ok(result.warnings.some((warning) => warning.includes('accepted 1 of 2')));
});

test('malformed correction responses retain validated articles and stop at three requests', async (context) => {
  const result = await exercise(context, [payload(draft(1), invalidDraft()), '{bad json', '{bad json']);
  assert.equal(result.articles.length, 1);
  assert.equal(result.requests.length, 3);
  assert.deepEqual(result.requests[1].correctionRequest, result.requests[2].correctionRequest);
});

test('malformed initial JSON does not consume the one correction', async (context) => {
  const result = await exercise(context, ['{bad json', payload(draft(1), invalidDraft()), payload(draft(2))]);
  assert.equal(result.articles.length, 2);
  assert.equal(result.requests.length, 3);
});

test('overfull correction JSON cannot erase a validated sibling', async (context) => {
  const result = await exercise(context, [payload(draft(1), invalidDraft()), payload(draft(1), draft(2))]);
  assert.equal(result.articles.length, 1);
  assert.equal(result.requests.length, 2);
});

test('a supported singleton does not trigger a quota-filling request', async (context) => {
  const result = await exercise(context, [payload(draft(1))]);
  assert.equal(result.articles.length, 1);
  assert.equal(result.requests.length, 1);
});

test('one-article runs use a one-article schema', async (context) => {
  const result = await exercise(context, [payload(draft(1))], 1);
  assert.equal(result.articles.length, 1);
});

test('an article that cites the media is sent back once to be rewritten', async (context) => {
  const cited = draft(1);
  cited.blocks[0] = { type: 'paragraph', text: `स्थानीय मीडिया रिपोर्ट के अनुसार ${paragraph}` };
  const result = await exercise(context, [payload(cited), payload(draft(1))], 1);
  assert.equal(result.articles.length, 1);
  assert.equal(result.requests.length, 2);
  assert.match(result.requests[1].correctionRequest.validationError, /came from the media \("मीडिया रिपोर्ट"\)/);
});

test('empty responses never become publishable articles', async (context) => {
  const result = await exercise(context, [payload()]);
  assert.equal(result.articles.length, 0);
  assert.equal(result.requests.length, 1);
});

test('quota errors still abort instead of publishing a partially generated batch', async (context) => {
  await assert.rejects(() => exercise(context, [payload(draft(1), invalidDraft()), new QuotaError('offline quota failure')]), QuotaError);
});

test('the Sanity client writes drafts and refuses anything that would go straight to the site', async (context) => {
  let writes = 0;
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    const parsed = new URL(url);
    assert.equal(parsed.hostname, 'g1o8uwxq.api.sanity.io');
    assert.equal(parsed.pathname, '/v2021-06-07/data/mutate/production');
    assert.equal(options.headers.Authorization, 'Bearer offline-test-token');
    writes++;
    assert.deepEqual(JSON.parse(options.body), { mutations: [{ createIfNotExists: { _id: 'drafts.offline-test-document' } }] });
    return new Response('{}', { headers: { 'content-type': 'application/json' } });
  });
  const client = sanityClient(configuration({ SANITY_API_TOKEN: 'offline-test-token' }));
  await assert.rejects(() => client.createDrafts([{ _id: 'drafts.offline-test-document' }, { _id: 'offline-test-document' }]), /drafts only/);
  assert.equal(writes, 0);
  await client.createDrafts([{ _id: 'drafts.offline-test-document' }]);
  assert.equal(writes, 1);
});

test('the sister site is read from its public CDN without a token, and only read', async (context) => {
  const since = '2026-10-03T06:00:00.000Z';
  const posts = [{ title: 'दूसरी साइट का शीर्षक', sourceIds: ['8abcdef0123456789abcdef0'] }];
  let reads = 0;
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    const parsed = new URL(url);
    assert.equal(parsed.hostname, 'uh81euwc.apicdn.sanity.io');
    assert.equal(parsed.pathname, '/v2021-06-07/data/query/production');
    assert.equal(parsed.searchParams.get('$since'), JSON.stringify(since));
    assert.match(parsed.searchParams.get('query'), /^\*\[_type == "post" && publishedAt >= \$since\]/);
    // A GET with no body and no credentials: neither site holds a key to the other.
    assert.ok(!options.method || options.method === 'GET');
    assert.equal(options.body, undefined);
    assert.deepEqual(Object.keys(options.headers), ['User-Agent']);
    reads++;
    return new Response(JSON.stringify({ result: reads === 1 ? posts : null }), { headers: { 'content-type': 'application/json' } });
  });
  assert.deepEqual(await sisterPosts(since), posts);
  await assert.rejects(() => sisterPosts(since), /TV10 India query failed/);
});

test('recent headlines from both sites are carried within their caps, and every source is kept', () => {
  const post = (site, index) => ({ title: `${site} शीर्षक ${index}`, sourceIds: [`${site}-${index}`] });
  const own = Array.from({ length: 130 }, (unused, index) => post('own', index));
  // A published post with unpublished edits comes back twice, once as its draft.
  own.splice(1, 0, structuredClone(own[0]));
  const sister = [
    // A headline both sites carry counts as this site's, and a post may lack either field.
    { title: own[2].title, sourceIds: null }, { title: null, sourceIds: ['sister-x'] },
    ...Array.from({ length: 70 }, (unused, index) => post('sister', index)),
  ];
  const { used, alreadyUsed, sisterTitles } = recentlyUsed(own, sister);
  assert.deepEqual(alreadyUsed, [
    ...Array.from({ length: 120 }, (unused, index) => `own शीर्षक ${index}`),
    ...Array.from({ length: 60 }, (unused, index) => `sister शीर्षक ${index}`),
  ]);
  assert.deepEqual([...sisterTitles], alreadyUsed.slice(120));
  assert.equal(used.size, 130 + 70 + 1);
  assert.ok(used.has('own-129') && used.has('sister-69') && used.has('sister-x'));
  assert.deepEqual(recentlyUsed([]), { used: new Set(), alreadyUsed: [], sisterTitles: new Set() });
});

test('the hourly schedule writes for every category with fresh news unless the repository variable caps it', () => {
  const hourly = configuration({ NEWSROOM_ARTICLE_COUNT: 'latest' });
  assert.equal(hourly.latestCount, 9);
  assert.equal(hourly.plan.latest, true);
  assert.equal(hourly.plan.count, 9);
  assert.equal(hourly.plan.perCategory, 1);
  assert.equal(configuration({ NEWSROOM_ARTICLE_COUNT: 'latest', NEWSROOM_LATEST_COUNT: '3' }).plan.count, 3);
  assert.throws(() => configuration({ NEWSROOM_ARTICLE_COUNT: 'latest', NEWSROOM_LATEST_COUNT: '10' }), /1-9/);
  // Office hours by default: 9:00 to 18:59 India time.
  assert.deepEqual(hourly.hours, { from: 9, to: 18 });
  assert.deepEqual(configuration({ NEWSROOM_HOURS: '0-23' }).hours, { from: 0, to: 23 });
  for (const hours of ['18-9', '9-24', 'nine to six']) assert.throws(() => configuration({ NEWSROOM_HOURS: hours }), /NEWSROOM_HOURS/, hours);
  // The manual runs are unchanged.
  assert.equal(configuration({ NEWSROOM_ARTICLE_COUNT: '18' }).latestCount, 0);
  assert.equal(configuration({ NEWSROOM_ARTICLE_COUNT: '18' }).plan.count, 18);
  assert.deepEqual(configuration({}).plan.categories, ['up']);
});

test('a category waits from its newest story, draft or published', () => {
  assert.deepEqual(lastWrittenByCategory([
    { category: 'up', createdAt: '2026-12-30T05:00:00Z' },
    { category: 'up', createdAt: '2026-12-30T09:00:00Z' },
    { category: 'uk', createdAt: null },
    { title: 'श्रेणी के बिना' },
  ]), { up: '2026-12-30T09:00:00Z' });
});

test('a repeat of a recent headline is dropped and its sources burned; a fresh one is kept and remembered', () => {
  const used = new Set();
  const alreadyUsed = ['उत्तराखंड में भारी बर्फबारी से रास्ते बंद'];
  const warnings = [];
  const repeat = { title: 'उत्तराखंड में भारी बर्फबारी से कई रास्ते बंद', sourceIds: ['a'] };
  const fresh = { title: 'दिल्ली मेट्रो की नई लाइन पर परीक्षण शुरू', sourceIds: ['b'] };
  assert.deepEqual(keepFresh('uk', [repeat, fresh], { alreadyUsed, used, warnings }), [fresh]);
  assert.deepEqual([...used], ['a', 'b']);
  assert.equal(alreadyUsed.at(-1), fresh.title);
  assert.match(warnings[0], /^uk: skipped ".*" as a repeat of "उत्तराखंड में भारी बर्फबारी से रास्ते बंद"$/);
});

test('an hourly run writes one article per fresh category, skips what fails, and keeps what Gemini wrote before stopping', async () => {
  const run = async ({ count = 9, sourcesFor, generateFor }) => {
    const asked = [];
    const warnings = [];
    let written = 0;
    const status = await latestArticles({
      plan: { count }, order: ['sports', 'up', 'world', 'dharma'],
      sourcesFor, warn: (warning) => warnings.push(warning),
      keep: (category, articles) => {
        written += articles.length;
        return articles;
      },
      generateFor: async (category, sources, requested) => { asked.push(`${category}:${requested}`); return generateFor(category); },
    });
    return { status, asked, warnings, written };
  };
  const oneSource = async (category) => (category === 'sports' ? [] : [{ id: `${category}-1` }]);
  const article = (category) => [{ title: category }];

  // sports had nothing readable and cost no request; up's article failed the checks; world
  // and dharma were written.
  let result = await run({ sourcesFor: oneSource, generateFor: (category) => (category === 'up' ? [] : article(category)) });
  assert.equal(result.status, 'generated');
  assert.deepEqual(result.asked, ['up:1', 'world:1', 'dharma:1']);
  assert.equal(result.written, 2);
  assert.deepEqual(result.warnings, ['sports: no readable source article this hour']);

  // The cap ends the hour: with two allowed, dharma is never asked.
  result = await run({ count: 2, sourcesFor: oneSource, generateFor: article });
  assert.deepEqual(result.asked, ['up:1', 'world:1']);
  assert.equal(result.written, 2);

  result = await run({ sourcesFor: oneSource, generateFor: () => [] });
  assert.equal(result.status, 'nothing-written');
  result = await run({ sourcesFor: async () => [], generateFor: article });
  assert.equal(result.status, 'nothing-new');
  assert.deepEqual(result.asked, []);

  // Gemini running out after one article: that one is kept; the rest wait for the next run.
  const quota = () => new QuotaError('Gemini generation: daily quota exhausted or free-tier quota unavailable');
  result = await run({ sourcesFor: oneSource, generateFor: (category) => { if (category === 'world') throw quota(); return article(category); } });
  assert.equal(result.status, 'generated');
  assert.equal(result.written, 1);
  assert.deepEqual(result.asked, ['up:1', 'world:1']);
  assert.match(result.warnings.at(-1), /^Gemini stopped after 1 article\(s\)/);

  // Out of quota, or not answering, before anything was written: the hour ends quietly,
  // with the reason recorded.
  result = await run({ sourcesFor: oneSource, generateFor: () => { throw quota(); } });
  assert.equal(result.status, 'quota-exhausted');
  assert.deepEqual(result.asked, ['up:1']);
  assert.match(result.warnings.at(-1), /^up: Gemini generation: daily quota exhausted/);
  result = await run({ sourcesFor: oneSource, generateFor: () => { throw new Error('Gemini generation: HTTP 503 (The model is overloaded.)'); } });
  assert.equal(result.status, 'gemini-unavailable');

  // Anything else is a real fault and still fails the run.
  await assert.rejects(() => run({ sourcesFor: oneSource, generateFor: () => { throw new Error('Sanity query: HTTP 500'); } }), /Sanity query: HTTP 500/);
});

test('an hourly run outside news hours stops before it contacts anything', async (context) => {
  // A window that leaves out the hour it is now in India, whatever that hour is.
  const now = Number(hourInIndia());
  const hours = now === 0 ? '1-23' : `0-${now - 1}`;
  let requests = 0;
  context.mock.method(globalThis, 'fetch', async () => { requests += 1; throw new Error('no request may be made outside news hours'); });
  const logged = [];
  context.mock.method(console, 'log', (line) => logged.push(String(line)));
  const saved = { ...process.env };
  const output = await mkdtemp(join(tmpdir(), 'newsroom-hours-'));
  context.after(async () => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    await rm(output, { recursive: true, force: true });
  });
  Object.assign(process.env, {
    NEWSROOM_ARTICLE_COUNT: 'latest', NEWSROOM_HOURS: hours, GEMINI_API_KEY: 'offline-test-key', GEMINI_MODEL: 'offline-test-model',
    SANITY_API_TOKEN: 'offline-test-token', NEWSROOM_OUTPUT_DIR: output,
  });
  await main(['--publish']);
  if (Number(hourInIndia()) !== now) return; // Crossed into the next hour mid-test.
  assert.equal(requests, 0);
  assert.deepEqual(await readdir(output), []);
  assert.ok(logged.some((line) => line.startsWith('Outside news hours')));
});

// One distinct headline per category for the simulated run: similar headlines would be
// dropped as repeats of each other.
const HEADLINES = {
  up: 'लखनऊ में नई सड़क का निर्माण शुरू', uk: 'देहरादून में पर्यटकों की भीड़ उमड़ी', delhi: 'दिल्ली मेट्रो की नई लाइन पर परीक्षण',
  world: 'संयुक्त राष्ट्र ने राहत सामग्री भेजी', dharma: 'काशी विश्वनाथ मंदिर में विशेष आरती', business: 'शेयर बाजार में तेजी का रुख',
  sports: 'भारतीय टीम ने सीरीज अपने नाम की', others: 'देशभर में ठंड का प्रकोप बढ़ा', lifestyle: 'सर्दियों में सेहत के लिए आसान उपाय',
};

test('an hourly publish run reads every feed once and writes one draft for each fresh category the hour has not had', async (context) => {
  const feeds = JSON.parse(await readFile(new URL('./feeds.json', import.meta.url), 'utf8'));
  const now = Date.now();
  const filler = 'लखनऊ में नगर निगम ने शहर की नई सड़क का काम शुरू किया है। '.repeat(25);
  const page = `<html><head><meta property="og:title" content="सड़क"><meta property="article:published_time" content="${new Date(now - 20 * 60_000).toISOString()}"></head><body><article><p>${filler}${quote}</p></article></body></html>`;
  // Every configured feed answers with six fresh stories on its own publisher's site.
  const feedPages = new Map();
  const storyCategory = new Map();
  for (const [category, list] of Object.entries(feeds)) {
    list.forEach((feed, index) => {
      const url = typeof feed === 'string' ? feed : feed.index;
      const { origin } = new URL(url);
      const links = Array.from({ length: 6 }, (unused, n) => (typeof feed === 'string'
        ? `${origin}/offline-hourly/${category}-${index}-${n}`
        : `${origin}/local/uttarakhand/dehradun/news/offline-hourly-story-${index}${n}.html`));
      for (const link of links) storyCategory.set(link, category);
      feedPages.set(url, typeof feed === 'string'
        ? `<?xml version="1.0"?><rss><channel>${links.map((link, n) => `<item><title>खबर ${n}</title><link>${link}</link><pubDate>${new Date(now - (n + 1) * 600_000).toUTCString()}</pubDate></item>`).join('')}</channel></rss>`
        : `<html><body>${links.map((link) => `<a href="${new URL(link).pathname}">खबर</a>`).join('')}</body></html>`);
    });
  }
  const stored = [];
  const geminiRequests = [];
  const feedReads = [];
  const storyReads = [];
  context.mock.method(globalThis, 'fetch', async (input, options = {}) => {
    const url = new URL(input);
    const json = (body) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    if (url.hostname === 'g1o8uwxq.api.sanity.io') {
      assert.equal(options.headers.Authorization, 'Bearer offline-test-token');
      if (url.pathname.endsWith('/data/mutate/production')) {
        stored.push(...JSON.parse(options.body).mutations.map((mutation) => mutation.createIfNotExists));
        return json({});
      }
      const query = url.searchParams.get('query');
      if (query.startsWith('*[_id in $ids]')) return json({ result: stored.filter((document) => JSON.parse(url.searchParams.get('$ids')).includes(document._id)) });
      return json({ result: [] });
    }
    if (url.hostname === 'uh81euwc.apicdn.sanity.io') return json({ result: [] });
    if (url.hostname === 'generativelanguage.googleapis.com') {
      const request = JSON.parse(JSON.parse(options.body).contents[0].parts[0].text);
      geminiRequests.push(request);
      const [source] = request.sources;
      const article = {
        ...draft(1), title: HEADLINES[request.category], slug: `${request.category}-offline-story`,
        sourceIds: [source.id], evidence: [{ sourceId: source.id, quote }],
      };
      return json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(payload(article)) }] } }] });
    }
    if (url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow:\n');
    if (feedPages.has(url.href)) {
      feedReads.push(url.href);
      return new Response(feedPages.get(url.href));
    }
    if (storyCategory.has(url.href)) {
      storyReads.push(url.href);
      return new Response(page);
    }
    return new Response('Not found', { status: 404 });
  });
  const saved = { ...process.env };
  const output = await mkdtemp(join(tmpdir(), 'newsroom-hourly-'));
  context.after(async () => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    await rm(output, { recursive: true, force: true });
  });
  Object.assign(process.env, {
    NEWSROOM_ARTICLE_COUNT: 'latest', GEMINI_API_KEY: 'offline-test-key', GEMINI_MODEL: 'offline-test-model',
    SANITY_API_TOKEN: 'offline-test-token', NEWSROOM_REQUEST_INTERVAL_MS: '1000', NEWSROOM_OUTPUT_DIR: output,
    // Whatever time the tests run at.
    NEWSROOM_HOURS: '0-23',
  });
  delete process.env.GITHUB_STEP_SUMMARY;
  delete process.env.NEWSROOM_LATEST_COUNT;
  context.mock.method(console, 'log', () => {});
  context.mock.method(console, 'warn', () => {});
  const hour = hourInIndia();
  const day = dayInIndia();
  // Earlier in the hour the one-story version wrote this hour's up story, and an editor
  // has published it.
  stored.push({ _id: `newsroom-${day}-h${hour}-up-1`, _type: 'post', category: 'up', editorialStatus: 'approved', title: 'पहले से प्रकाशित खबर' });

  await main(['--publish']);
  if (hourInIndia() !== hour) return; // Crossed into the next hour mid-test: nothing to compare.
  // Every other category has news ten minutes old and nothing written in the fortnight, so
  // all eight are written, in the configured order.
  const others = Object.keys(HEADLINES).filter((category) => category !== 'up');
  assert.deepEqual(geminiRequests.map((request) => request.category), others);
  assert.ok(geminiRequests.every((request) => request.requestedArticleCount === 1 && request.sources.length === 3));
  const written = stored.slice(1);
  assert.deepEqual(written.map((document) => document._id), others.map((category) => `drafts.newsroom-${day}-h${hour}-${category}-1`));
  assert.ok(written.every((document) => document.editorialStatus === 'in-review'));
  assert.deepEqual(written.map((document) => document.title), others.map((category) => HEADLINES[category]));
  // Every feed was read once, and each category written fetched three articles, all its own.
  const configured = Object.values(feeds).flat().map((feed) => (typeof feed === 'string' ? feed : feed.index));
  assert.deepEqual([...feedReads].sort(), [...configured].sort());
  for (const category of Object.keys(HEADLINES)) assert.equal(storyReads.filter((url) => storyCategory.get(url) === category).length, category === 'up' ? 0 : 3, category);
  const [run] = await readdir(output);
  const report = JSON.parse(await readFile(join(output, run, 'report.json'), 'utf8'));
  assert.equal(report.status, 'awaiting-approval');
  assert.deepEqual(report.order, others);
  assert.equal(report.articles.length, 8);
  assert.ok(report.warnings.includes('This IST hour already has articles in up; writing up to 8 more in other categories'));
  // Nothing the run leaves behind says where a story came from: not the drafts, not the
  // report or the GitHub summary, not the documents file.
  assert.ok(written.every((document) => Object.keys(document.newsroom).sort().join() === 'batchSize,day,sourceIds'));
  const leftBehind = [JSON.stringify(written), ...await Promise.all(['report.json', 'report.md', 'documents.json'].map((file) => readFile(join(output, run, file), 'utf8')))].join('\n');
  assert.ok(!/offline-hourly|\/local\/uttarakhand\/|This source text contains/.test(leftBehind));

  // GitHub starting the workflow again within the hour writes nothing more.
  await main(['--publish']);
  if (hourInIndia() !== hour) return;
  assert.equal(geminiRequests.length, 8);
  assert.equal(stored.length, 9);
});
