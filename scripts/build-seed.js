// Regenerates data/seed.json from the sample stories below: `npm run seed`.
// The seed is illustrative sample data for a first run, not a statement of current events.
import { writeFile } from 'node:fs/promises';
import { DualMatrix } from '../src/model/DualMatrix.js';

const m = new DualMatrix();
const S = {};
const add = (key, title, region, tags, summary = '') => {
  S[key] = m.addStory({ id: key, title, region, tags, summary }).id;
};

add('redsea', 'Red Sea shipping attacks and rerouting', 'Middle East', ['shipping', 'trade', 'yemen', 'suez']);
add('ukraine', 'Russia–Ukraine war and ceasefire diplomacy', 'Europe', ['russia', 'ukraine', 'war', 'diplomacy']);
add('sanctions', 'EU and G7 sanctions on Russia', 'Europe', ['russia', 'sanctions', 'energy', 'eu']);
add('opec', 'OPEC+ oil production policy', 'Global', ['oil', 'energy', 'opec', 'russia', 'saudi arabia']);
add('tariffs', 'US–China tariffs and export controls', 'Asia-Pacific', ['china', 'united states', 'trade', 'semiconductors']);
add('taiwan', 'Military activity in the Taiwan Strait', 'Asia-Pacific', ['china', 'taiwan', 'military', 'united states']);
add('chips', 'Global semiconductor supply chain', 'Global', ['semiconductors', 'taiwan', 'supply chain', 'trade']);
add('lng', 'European energy prices and LNG imports', 'Europe', ['energy', 'lng', 'eu', 'shipping']);
add('gaza', 'Israel–Gaza conflict and regional diplomacy', 'Middle East', ['israel', 'gaza', 'war', 'diplomacy']);
add('sudan', 'Sudan civil war and humanitarian crisis', 'Africa', ['sudan', 'war', 'humanitarian']);
add('minerals', 'Competition over critical minerals', 'Global', ['minerals', 'china', 'supply chain', 'trade']);
add('nato', 'NATO defence spending commitments', 'Europe', ['nato', 'defence', 'eu', 'united states']);

const link = (a, b, ab, ba, aff, note) => m.setLink(S[a], S[b], { influenceAB: ab, influenceBA: ba, affinity: aff, note });

link('gaza', 'redsea', 0.7, 0.2, 0.6, 'Attacks on shipping have been framed as linked to the Gaza war.');
link('redsea', 'lng', 0.5, 0, 0.4, 'Rerouting around Africa raises transit time and costs for LNG cargoes.');
link('redsea', 'opec', 0.3, 0, 0.3, 'Shipping risk premia feed into oil prices.');
link('ukraine', 'sanctions', 0.8, -0.3, 0.9, 'War drives sanctions; sanctions aim to constrain war financing.');
link('sanctions', 'opec', 0.4, 0.3, 0.6, 'Price caps and export routes interact with OPEC+ supply decisions.');
link('ukraine', 'lng', 0.6, 0, 0.7, 'Loss of pipeline gas pushed Europe toward LNG.');
link('ukraine', 'nato', 0.8, 0.3, 0.8, 'War is the main driver of higher defence spending.');
link('tariffs', 'chips', 0.7, 0.3, 0.8, 'Export controls target advanced chips and tools.');
link('taiwan', 'chips', 0.6, 0.2, 0.8, 'Taiwan concentrates leading-edge chip fabrication.');
link('tariffs', 'taiwan', 0.3, 0.4, 0.5, 'Trade and security tensions reinforce each other.');
link('tariffs', 'minerals', 0.5, 0.4, 0.7, 'Mineral export curbs are used as trade leverage.');
link('minerals', 'chips', 0.4, 0, 0.5, 'Gallium, germanium and rare earths feed chip supply chains.');
link('opec', 'lng', 0.3, 0, 0.4, 'Oil and gas prices are partly linked through contracts.');
link('gaza', 'sudan', 0, 0, 0.2, 'Competing for humanitarian attention and Gulf diplomacy.');

await writeFile(new URL('../data/seed.json', import.meta.url), JSON.stringify({ stories: m.stories, links: m.toLinks() }, null, 2));
console.log(`seed.json written: ${m.size} stories, ${m.edges().length} edges`);
