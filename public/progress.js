const CHRONOLOGICAL_ORDER = [
    'shiji',
    'hanshu',
    'houhanshu',
    'sanguozhi',
    'jinshu',
    'songshu',
    'nanqishu',
    'liangshu',
    'chenshu',
    'weishu',
    'beiqishu',
    'zhoushu',
    'suishu',
    'nanshi',
    'beishi',
    'jiutangshu',
    'xintangshu',
    'jiuwudaishi',
    'xinwudaishi',
    'songshi',
    'liaoshi',
    'jinshi',
    'yuanshi',
    'mingshi'
];

const OTHER_WORKS_ORDER = ['zizhitongjian', 'qingshigao'];
const VALID_STATES = new Set(['current', 'date-review', 'editorial-review', 'identity-review', 'rereview', 'missing']);
const STATE_LABELS = {
    current: 'Preliminary checks passed; completion unverified',
    'date-review': 'Date audit needed',
    'editorial-review': 'Proposed repairs pending',
    'identity-review': 'Person identity or source rereview needed',
    rereview: 'Source rereview needed',
    missing: 'No accepted extraction'
};

function sleep(milliseconds) {
    return new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function loadJson(url) {
    const delays = [0, 300, 900];
    let lastError;
    for (const delay of delays) {
        if (delay) await sleep(delay);
        try {
            const response = await fetch(url, { cache: 'no-store' });
            if (response.ok) return response.json();
            const retryable = response.status === 429 || response.status >= 500;
            lastError = new Error(`Could not load ${url}: HTTP ${response.status}`);
            if (!retryable) throw lastError;
        } catch (error) {
            lastError = error;
        }
    }
    throw lastError;
}

function requireCondition(condition, message) {
    if (!condition) throw new Error(`Glossary progress data error: ${message}`);
}

function formatInteger(value) {
    return Number(value || 0).toLocaleString();
}

function formatPercent(value) {
    return `${Number(value || 0).toFixed(1)}%`;
}

function metric(label, value, note) {
    const item = document.createElement('div');
    item.className = 'corpus-metric';

    const labelElement = document.createElement('div');
    labelElement.className = 'corpus-metric-label';
    labelElement.textContent = label;

    const valueElement = document.createElement('div');
    valueElement.className = 'corpus-metric-value';
    valueElement.textContent = formatInteger(value);

    item.append(labelElement, valueElement);
    if (note) {
        const noteElement = document.createElement('div');
        noteElement.className = 'corpus-metric-note';
        noteElement.textContent = note;
        item.append(noteElement);
    }
    return item;
}

function renderPublishedGlossary(status) {
    const publication = status?.publication;
    const certificate = status?.certificate;
    requireCondition(status?.published === true && status.preview === false &&
        publication?.mode === 'certified-scope' && certificate?.kind === 'certified-website-people' &&
        certificate.schemaVersion === 1 && Array.isArray(certificate.gates), 'missing certified glossary publication');

    for (const field of ['sourceChapters', 'publishedChapters', 'publishedNonemptyChapters', 'zeroPersonReviews', 'publishedPeople']) {
        requireCondition(Number.isInteger(publication[field]) && publication[field] >= 0, `invalid publication ${field}`);
    }
    const scopes = new Map();
    let nonempty = 0;
    for (const gate of certificate.gates) {
        requireCondition(/^[a-z0-9_-]+$/.test(gate?.book ?? '') && /^\d{3}$/.test(gate.chapter ?? '') &&
            Number.isInteger(gate.personCount) && gate.personCount >= 0, 'invalid published chapter gate');
        const scope = `${gate.book}/${gate.chapter}`;
        requireCondition(!scopes.has(scope), `duplicate published chapter gate ${scope}`);
        scopes.set(scope, gate.personCount);
        if (gate.personCount > 0) nonempty += 1;
    }
    requireCondition(nonempty > 0 && publication.sourceChapters >= scopes.size && publication.publishedChapters === scopes.size &&
        publication.publishedNonemptyChapters === nonempty && publication.zeroPersonReviews === scopes.size - nonempty &&
        publication.publishedPeople > 0 && publication.publishedPeople === status.people,
    'published totals do not match the website certificate');

    const metrics = document.getElementById('published-glossary-metrics');
    metrics.className = 'corpus-metrics';
    metrics.replaceChildren(
        metric('Chapters with people', nonempty, `Of ${formatInteger(publication.sourceChapters)} chapters.`),
        metric('Zero-person reviews', publication.zeroPersonReviews, 'Reviewed chapters with no named people.'),
        metric('Person pages', publication.publishedPeople)
    );
    document.getElementById('published-glossary-status').textContent = '';
    return scopes;
}

async function loadPublishedGlossary() {
    try {
        return renderPublishedGlossary(await loadJson('data/people/site-status.json'));
    } catch (error) {
        console.error(error);
        document.getElementById('published-glossary-status').textContent = 'Published glossary counts could not be verified.';
        return null;
    }
}

function validateSummary(summary) {
    requireCondition(summary && typeof summary === 'object', 'missing peopleGlossary summary');
    const integerFields = [
        'currentPromptVersion',
        'sourceChapters',
        'extractedChapters',
        'currentChapters',
        'preliminaryChapters',
        'dateReviewChapters',
        'dateAuditedChapters',
        'editorialReviewChapters',
        'identityReviewChapters',
        'identityReviewedChapters',
        'identityPendingChapters',
        'identityPendingCases',
        'reviewedAmbiguousCases',
        'reviewedAmbiguousPeople',
        'zeroPersonExtractions',
        'rereviewChapters',
        'missingChapters',
        'peopleRecords',
        'factClaims',
        'familyRelationships',
        'attestations',
        'appliedTranslationRepairs',
        'pendingTranslationRepairs'
    ];
    for (const field of integerFields) {
        requireCondition(Number.isInteger(summary[field]) && summary[field] >= 0, `invalid ${field}`);
    }
    requireCondition(
        summary.sourceChapters === summary.currentChapters + summary.rereviewChapters + summary.missingChapters,
        'chapter state counts do not add up'
    );
    requireCondition(
        summary.extractedChapters === summary.currentChapters + summary.rereviewChapters,
        'extracted chapter count is inconsistent'
    );
    requireCondition(
        summary.sourceChapters === summary.preliminaryChapters + summary.dateReviewChapters + summary.editorialReviewChapters +
            summary.identityReviewChapters + summary.rereviewChapters + summary.missingChapters,
        'preliminary review states do not add up'
    );
}

function renderOverview(summary) {
    validateSummary(summary);
    const percent = summary.sourceChapters > 0
        ? (summary.preliminaryChapters / summary.sourceChapters) * 100
        : 0;
    const editorialPercent = summary.sourceChapters > 0
        ? (summary.editorialReviewChapters / summary.sourceChapters) * 100
        : 0;
    const identityPercent = summary.sourceChapters > 0
        ? (summary.identityReviewChapters / summary.sourceChapters) * 100
        : 0;
    const rereviewPercent = summary.sourceChapters > 0
        ? (summary.rereviewChapters / summary.sourceChapters) * 100
        : 0;

    document.getElementById('coverage-percent').textContent = formatPercent(percent);
    document.getElementById('coverage-current').style.width = `${percent}%`;
    document.getElementById('coverage-dates').style.width = `${summary.sourceChapters ? summary.dateReviewChapters / summary.sourceChapters * 100 : 0}%`;
    document.getElementById('coverage-editorial').style.width = `${editorialPercent}%`;
    document.getElementById('coverage-identity').style.width = `${identityPercent}%`;
    document.getElementById('coverage-rereview').style.width = `${rereviewPercent}%`;
    document.getElementById('coverage-track').setAttribute('aria-valuenow', percent.toFixed(1));

    const metrics = document.getElementById('corpus-metrics');
    metrics.replaceChildren(
        metric('Preliminary checks passed', summary.preliminaryChapters, 'Current extraction, date audit, no pending proposed repairs, and independently reviewed chapter identities; not a completion or publication count.'),
        metric('Date audits', summary.dateAuditedChapters, `${formatInteger(summary.dateReviewChapters)} current extractions await date approval.`),
        metric('Identity review pending', summary.identityPendingChapters, `${formatInteger(summary.identityPendingCases)} source identifications await review; reviewed cross-chapter uncertainty does not block a chapter.`),
        metric('Needs rereview', summary.rereviewChapters, 'Extracted under an earlier contract.'),
        metric('No accepted extraction', summary.missingChapters, 'No extraction is included in this site data.'),
        metric('Individual records', summary.peopleRecords, 'Chapter-local people gathered so far.'),
        metric('Historical facts', summary.factClaims, `${formatInteger(summary.attestations)} attestations recorded.`)
    );

    const publicationNote = document.getElementById('publication-note');
    publicationNote.textContent = `${formatInteger(summary.preliminaryChapters)} of ${formatInteger(summary.sourceChapters)} chapters have passed the preliminary checks shown here. These checks do not establish whole-chapter editorial review, verified links or ebook readiness, or publication. ` +
        `${formatInteger(summary.extractedChapters)} chapters have source extractions. ${formatInteger(summary.reviewedAmbiguousCases)} reviewed source identifications retain cross-chapter uncertainty. ${formatInteger(summary.zeroPersonExtractions)} current extractions report no people; they do not establish nonempty chapter completion. ` +
        `${formatInteger(summary.familyRelationships)} family relationships have been recorded so far.`;
    if (summary.pendingTranslationRepairs > 0) {
        publicationNote.textContent += ` ${formatInteger(summary.pendingTranslationRepairs)} translation repairs remain proposed.`;
    }
}

function chapterTitle(chapter) {
    if (typeof chapter.title === 'string') return chapter.title;
    return chapter.title?.en || chapter.title?.zh || `Chapter ${chapter.chapter}`;
}

function chapterTooltip(chapter, people, publishedPeople) {
    const glossary = publishedPeople === undefined ? STATE_LABELS[people.glossaryState] :
        publishedPeople === 0 ? 'Reviewed, no named people' : `Published glossary · ${formatInteger(publishedPeople)} people`;
    const lines = [
        `${chapter.chapter}: ${chapterTitle(chapter)}`,
        `Glossary: ${glossary}`,
        `Date audit: ${people.dateAudit.status}`
    ];
    if (people.state !== 'missing') {
        lines.push(
            `Named records: ${formatInteger(people.peopleRecords)}`,
            `Facts: ${formatInteger(people.factClaims)}`,
            `Attestations: ${formatInteger(people.attestations)}`,
            `Family relationships: ${formatInteger(people.familyRelationships)}`,
            `Translation fixes applied: ${formatInteger(people.appliedTranslationRepairs)}`,
            `Extraction prompt: v${people.promptVersion}`
        );
        if (people.identityReview) {
            lines.push(`Independent identity reviews: ${formatInteger(people.identityReview.approvedCases)} of ${formatInteger(people.identityReview.targetCases)}`);
            lines.push(`Reviewed identifications retaining uncertainty: ${formatInteger(people.identityReview.reviewedAmbiguousCases)}`);
        }
    }
    return lines.join('\n');
}

function bookStats(book) {
    const stats = { current: 0, 'date-review': 0, 'editorial-review': 0, 'identity-review': 0, rereview: 0, missing: 0, people: 0, facts: 0 };
    for (const chapter of book.chapters || []) {
        const people = chapter.peopleGlossary;
        requireCondition(people && VALID_STATES.has(people.glossaryState), `invalid chapter state in ${chapter.chapter}`);
        stats[people.glossaryState] += 1;
        stats.people += Number(people.peopleRecords || 0);
        stats.facts += Number(people.factClaims || 0);
    }
    stats.total = stats.current + stats['date-review'] + stats['editorial-review'] + stats['identity-review'] + stats.rereview + stats.missing;
    return stats;
}

function statItem(state, text) {
    const item = document.createElement('span');
    item.className = 'book-stat';
    const swatch = document.createElement('i');
    swatch.className = `status-swatch ${state}`;
    const label = document.createElement('span');
    label.textContent = text;
    item.append(swatch, label);
    return item;
}

function createBookSection(bookId, book, publishedScopes = null) {
    requireCondition(Array.isArray(book.chapters), `${bookId} has no chapter list`);
    const stats = bookStats(book);
    const percent = stats.total > 0 ? (stats.current / stats.total) * 100 : 0;
    const section = document.createElement('section');
    section.className = 'book-progress-section';
    section.id = `book-progress-${bookId}`;

    const header = document.createElement('div');
    header.className = 'book-progress-header';
    const identity = document.createElement('div');
    const title = document.createElement('h3');
    title.className = 'book-progress-title';
    title.textContent = book.name;
    const subtitle = document.createElement('div');
    subtitle.className = 'book-subtitle';
    subtitle.textContent = [book.chinese, book.pinyin ? `(${book.pinyin})` : '', book.dynasty].filter(Boolean).join(' ');
    identity.append(title, subtitle);
    const percentElement = document.createElement('div');
    percentElement.className = 'book-progress-percent';
    percentElement.textContent = formatPercent(percent);
    header.append(identity, percentElement);

    const statsRow = document.createElement('div');
    statsRow.className = 'book-progress-stats';
    if (publishedScopes) {
        const publishedCounts = book.chapters.map(chapter => publishedScopes.get(`${bookId}/${chapter.chapter}`));
        const published = publishedCounts.filter(count => count > 0).length;
        const zero = publishedCounts.filter(count => count === 0).length;
        statsRow.append(
            statItem('published', `${formatInteger(published)} with a published glossary`),
            statItem('zero-person', `${formatInteger(zero)} reviewed without named people`)
        );
    }
    statsRow.append(
        statItem('current', `${formatInteger(stats.current)} preliminary checks passed`),
        statItem('date-review', `${formatInteger(stats['date-review'])} date review`),
        statItem('identity-review', `${formatInteger(stats['identity-review'])} person review`),
        statItem('editorial-review', `${formatInteger(stats['editorial-review'])} proposed repairs pending`),
        statItem('rereview', `${formatInteger(stats.rereview)} source rereview`),
        statItem('missing', `${formatInteger(stats.missing)} without accepted extraction`)
    );
    const records = document.createElement('span');
    records.textContent = `${formatInteger(stats.people)} individual records · ${formatInteger(stats.facts)} facts`;
    statsRow.append(records);

    const grid = document.createElement('div');
    grid.className = 'chapter-progress-grid';
    for (const chapter of book.chapters) {
        const people = chapter.peopleGlossary;
        const publishedPeople = publishedScopes?.get(`${bookId}/${chapter.chapter}`);
        const tooltip = chapterTooltip(chapter, people, publishedPeople);
        const state = publishedPeople === undefined ? people.glossaryState :
            publishedPeople === 0 ? 'zero-person' : 'published';
        const square = document.createElement('a');
        square.className = `chapter-progress-square ${state}`;
        square.href = `${bookId}/${chapter.chapter}.html`;
        square.dataset.tooltip = tooltip;
        square.title = tooltip.replaceAll('\n', ' | ');
        square.setAttribute('aria-label', tooltip.replaceAll('\n', '. '));
        grid.append(square);
    }

    section.append(header, statsRow, grid);
    return section;
}

function appendBookGroup(container, heading, bookIds, books, publishedScopes) {
    const groupHeading = document.createElement('h3');
    groupHeading.className = 'progress-group-heading';
    groupHeading.textContent = heading;
    container.append(groupHeading);
    for (const bookId of bookIds) {
        requireCondition(books.has(bookId), `missing progress chunk for ${bookId}`);
        container.append(createBookSection(bookId, books.get(bookId), publishedScopes));
    }
}

async function init() {
    const loading = document.getElementById('loading');
    const progressContent = document.getElementById('progress-content');
    const loadingStatus = document.getElementById('books-loading-status');
    const publishedGlossary = loadPublishedGlossary();
    try {
        const index = await loadJson('data/progress.json');
        requireCondition(index.chunked === true && index.bookChunks, 'progress index is not chunked');
        renderOverview(index.peopleGlossary);

        const allBookIds = [...CHRONOLOGICAL_ORDER, ...OTHER_WORKS_ORDER];
        requireCondition(Object.keys(index.bookChunks).length === allBookIds.length, 'book chunk count does not match the corpus');
        loading.textContent = 'Loading chapter ledger...';

        let loadedCount = 0;
        const entries = await Promise.all(allBookIds.map(async bookId => {
            const chunkUrl = index.bookChunks[bookId];
            requireCondition(typeof chunkUrl === 'string', `missing chunk URL for ${bookId}`);
            const chunk = await loadJson(chunkUrl);
            loadedCount += 1;
            loadingStatus.textContent = `Loaded ${loadedCount} of ${allBookIds.length} works`;
            requireCondition(chunk.bookId === bookId && chunk.book, `invalid progress chunk for ${bookId}`);
            return [bookId, chunk.book];
        }));

        const books = new Map(entries);
        const container = document.getElementById('books-container');
        const publishedScopes = await publishedGlossary;
        appendBookGroup(container, 'Twenty-Four Histories', CHRONOLOGICAL_ORDER, books, publishedScopes);
        appendBookGroup(container, 'Other Works', OTHER_WORKS_ORDER, books, publishedScopes);
        loadingStatus.textContent = '';

        const updated = new Date(index.generatedAt);
        requireCondition(!Number.isNaN(updated.getTime()), 'generatedAt is invalid');
        document.getElementById('last-updated').textContent = `Deployed site data generated ${updated.toLocaleString(undefined, {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
            timeZoneName: 'short'
        })}`;

        loading.hidden = true;
        progressContent.hidden = false;
    } catch (error) {
        console.error(error);
        loading.textContent = 'Glossary progress could not be loaded. Please try again shortly.';
        loadingStatus.textContent = '';
    }
}

document.addEventListener('DOMContentLoaded', init);
