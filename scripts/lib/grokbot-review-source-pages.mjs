const MAX_PAGE_UNITS = 16;
const MAX_PAGE_BYTES = 24 * 1024;
const MAX_INITIAL_UNITS = 48;
const SOURCE_KEY = /^[a-z0-9_-]+:\d{3}:[a-zA-Z0-9_-]+$/u;

const unitKey = ({ book, chapter, id }) => `${book}:${chapter}:${id}`;
const size = value => Buffer.byteLength(JSON.stringify(value));

// The original broker job contains every unit and stays the report's authority.
// Only delivery is projected. Page IDs are derived from the same sealed bytes.
export function grokbotReviewSourcePages(packet) {
  if (!Object.hasOwn(packet, 'initialSourceUnitKeys')) return null;
  const { initialSourceUnitKeys: keys, nativeTransport, ...rest } = packet;
  if (!Array.isArray(keys) || !keys.length || keys.length > MAX_INITIAL_UNITS ||
      !keys.every(key => typeof key === 'string' && SOURCE_KEY.test(key)) || new Set(keys).size !== keys.length ||
      !Array.isArray(nativeTransport?.units) || !nativeTransport.units.length) {
    throw new Error('Invalid sealed source paging selection');
  }
  const remaining = new Set(keys);
  const seen = new Set();
  const initial = [];
  const deferred = [];
  for (const unit of nativeTransport.units) {
    if (!unit || !['book', 'chapter', 'id', 'zh', 'en', 'literal'].every(key => typeof unit[key] === 'string')) {
      throw new Error('Paged source requires exact unit IDs, Chinese, and both English fields');
    }
    const key = unitKey(unit);
    if (!SOURCE_KEY.test(key) || seen.has(key) || size([unit]) > MAX_PAGE_BYTES) {
      throw new Error('Invalid, repeated, or oversized sealed source unit');
    }
    seen.add(key);
    (remaining.delete(key) ? initial : deferred).push(unit);
  }
  if (remaining.size || size(initial) > MAX_PAGE_BYTES) throw new Error('Missing or oversized initial sealed source selection');

  const chunks = [];
  let page = [];
  for (const unit of deferred) {
    if (page.length === MAX_PAGE_UNITS || size([...page, unit]) > MAX_PAGE_BYTES) {
      chunks.push(page);
      page = [];
    }
    page.push(unit);
  }
  if (page.length) chunks.push(page);
  const pages = new Map(chunks.map((units, i) => [`review-source-${i + 1}`, units]));
  const sourcePages = [...pages].map(([chunkId, units]) => ({ chunkId, unitKeys: units.map(unitKey) }));
  return { packet: { ...rest, nativeTransport: { ...nativeTransport, units: initial }, sourcePages }, pages };
}
