import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFeed, isPrivateIp, topicMatchers, NoMatches } from '../server/ingest.js';
import { extractJson, normalizeUrl } from '../server/claude.js';

test('parses RSS 2.0', () => {
  const items = parseFeed(`<?xml version="1.0"?><rss><channel><title>Wire</title>
    <item><title>Talks &amp; tariffs</title><link>https://n.com/a</link><description>&lt;p&gt;Body&lt;/p&gt;</description><pubDate>Tue, 08 Dec 2026 10:00:00 GMT</pubDate></item>
    <item><title>Second</title><link>https://n.com/b</link></item></channel></rss>`);
  assert.equal(items.length, 2);
  assert.equal(items[0].title, 'Talks & tariffs');
  assert.equal(items[0].description, 'Body');
  assert.equal(items[0].publisher, 'Wire');
});

test('parses Atom and RSS 1.0 (RDF)', () => {
  const atom = parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom"><title>A</title>
    <entry><title>E1</title><link rel="alternate" href="https://a.com/1"/><updated>2026-12-01T00:00:00Z</updated></entry></feed>`);
  assert.equal(atom[0].url, 'https://a.com/1');
  const rdf = parseFeed(`<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><channel><title>R</title></channel>
    <item rdf:about="https://r.com/1"><title>R1</title><link>https://r.com/1</link></item></rdf:RDF>`);
  assert.equal(rdf[0].title, 'R1');
});

test('extractJson handles fences and surrounding prose', () => {
  assert.deepEqual(extractJson('Here you go:\n```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('blah {"stories":[]} done'), { stories: [] });
  assert.equal(extractJson('no json'), null);
});

test('normalizeUrl strips tracking, hash, www, trailing slash', () => {
  assert.equal(normalizeUrl('https://www.x.com/a/?utm_source=t#h'), normalizeUrl('https://x.com/a'));
});

test('private IPs are blocked', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.20.0.1', '169.254.169.254', '::1', '::ffff:10.0.0.1']) assert.ok(isPrivateIp(ip), ip);
  assert.equal(isPrivateIp('8.8.8.8'), false);
});

test('topic filter: whole words for short terms, prefixes for long ones', () => {
  const hits = (q, text) => topicMatchers(q).some((re) => re.test(text));
  assert.ok(hits('AI', 'New AI rules in Brussels'), 'two-letter topics used to be dropped');
  assert.ok(hits('EU', 'EU sanctions package'));
  assert.ok(!hits('eu', 'A neutral stance'), 'short words match whole words only');
  assert.ok(hits('sanction', 'Fresh sanctions on Russia'), 'long words match as prefixes');
  assert.ok(!hits('ship', 'A new relationship'), 'no mid-word matches');
  assert.ok(hits('nvidia, chips', 'Chips exports to China'), 'comma-separated topics: any word may match');
  assert.doesNotThrow(() => topicMatchers('C++ (lang) [x]'), 'regex characters are escaped');
  assert.deepEqual(topicMatchers('a'), [], 'nothing usable: no filter at all');
});

test('no topic matches is a 200 result, not an error', () => {
  const e = new NoMatches('none');
  assert.equal(e.status, 200);
});
