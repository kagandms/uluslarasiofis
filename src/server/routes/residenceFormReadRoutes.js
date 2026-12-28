import { findCountryCodeByName } from '../../public/countryData.js';
import { readIstanbulDate } from '../../shared/age.js';
import { readScannedFormPage } from '../../shared/residenceFormScan.js';
import { allowInsecureLocalCookie, createOpaqueSessionToken, readCookie } from '../auth/sessionToken.js';
import { ApiError } from '../domain/errors.js';
import { readJpegSize } from '../domain/jpeg-size.js';
import { readJsonBody } from '../http/requestBody.js';
import { RESIDENCE_FORM_READ_ADDRESS_LIMIT, RESIDENCE_FORM_READ_BROWSER_LIMIT, RESIDENCE_FORM_READ_GLOBAL_LIMIT,
    RESIDENCE_FORM_READ_PAGE_LIMIT } from '../security/application-rate-limits.js';
import { consumePublicRateLimit, hashRateLimitIdentity } from '../security/requestRateLimit.js';
import { cancelOfficePages, estimateOfficeRead, isStudentReadingOn, readOfficePageLines } from '../services/officeOcrReader.js';
import { createResidenceFormReadGrants, deriveReadJobId, GRANT_SECONDS } from '../services/residenceFormReadGrants.js';
import { createRepositories, requireMethod, requireSameOrigin } from './shared.js';

const BASE_PATH = '/api/public/residence-form-reads';
const PAGE_NUMBERS = Object.freeze([1, 2]);
const MAX_IMAGE_BYTES = 3_000_000;
// The browser sends at most 2300 px. A smaller side than 600 px is unreadable; a larger one only slows the PC down.
const MIN_SIDE_PX = 600;
const MAX_SIDE_PX = 2600;
const MAX_PIXELS = 6_000_000;
/** The browser gives up after 45 seconds in all, so a longer wait serves nobody. */
const READ_LIMIT_MS = 45_000;
const BROWSER_COOKIE = 'residence_form_reader';
const BROWSER_COOKIE_SECONDS = 86_400;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const ALLOWED_CELL_FIELDS = new Set(['first_name', 'last_name', 'student_email']);
const MAX_CELL_ANCHORS = 24;
const MAX_CELL_ITEMS = 12;
const MAX_CELL_TEXT_LENGTH = 200;

const isCellPoint = (point) => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite);
const isCellBox = (box) => Array.isArray(box) && box.length === 4 && box.every(Number.isFinite);

/** Keeps only bounded label anchors and allowed candidate cells so malformed scan output never leaves the route. */
export function sanitizePageCells(cells) {
    if (!cells || typeof cells !== 'object' || Array.isArray(cells)) return null;
    if (!Array.isArray(cells.anchors) || cells.anchors.length > MAX_CELL_ANCHORS || !cells.anchors.every(isCellBox)) return null;
    if (!Array.isArray(cells.items) || cells.items.length > MAX_CELL_ITEMS) return null;
    const items = [];
    for (const item of cells.items) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
        if (typeof item.field !== 'string' || !ALLOWED_CELL_FIELDS.has(item.field)) return null;
        if (typeof item.text !== 'string' || item.text.length === 0 || item.text.length > MAX_CELL_TEXT_LENGTH) return null;
        if (!Array.isArray(item.quad) || item.quad.length !== 4 || !item.quad.every(isCellPoint)) return null;
        items.push({ field: item.field, text: item.text, quad: item.quad.map(([x, y]) => [x, y]) });
    }
    return { anchors: cells.anchors.map(([left, top, right, bottom]) => [left, top, right, bottom]), items };
}

const unavailable = () => new ApiError(503, 'FORM_READ_UNAVAILABLE', 'Form şu anda otomatik okunamıyor. Bilgilerinizi yazarak devam edin.', true);
const grantRequired = () => new ApiError(401, 'FORM_READ_GRANT_REQUIRED', 'Okuma izni yok veya süresi doldu. Bilgilerinizi yazarak devam edin.');
const cancelled = () => new ApiError(409, 'FORM_READ_CANCELLED', 'Form okuma iptal edildi.');
const tooLarge = () => new ApiError(413, 'REQUEST_TOO_LARGE', 'Sayfa görüntüsü boyut sınırını aşıyor.');

/** One IPv6 customer owns a whole /64, so only that part names the sender. */
function readSender(request) {
    const address = request.headers.get('CF-Connecting-IP') || 'unknown-client';
    if (!address.includes(':') || address.includes('.')) return address;
    const [head, tail = ''] = address.toLowerCase().split('::');
    const [left, right] = [head, tail].map((part) => part.split(':').filter(Boolean));
    const groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
    return groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':');
}

const readSource = (request) => hashRateLimitIdentity(`residence-form-read-source:${readSender(request)}`);

function takeSlot(repositories, limit, identity = limit.identity) {
    return consumePublicRateLimit(repositories.rateLimits, { ...limit, identity, nowSeconds: Math.floor(Date.now() / 1000) });
}

async function requireSlot(repositories, limit, identity) {
    if (await takeSlot(repositories, limit, identity)) return;
    throw new ApiError(429, 'RATE_LIMITED', 'Çok fazla istek yapıldı. Bilgilerinizi yazarak devam edin.', true);
}

function buildCookie(request, environment, { name, value, maxAge }) {
    const secure = allowInsecureLocalCookie(environment, request) ? '' : ' Secure;';
    return `${name}=${value}; HttpOnly;${secure} SameSite=Strict; Path=${BASE_PATH}; Max-Age=${maxAge}`;
}

/** The id is part of the name, so a second tab or a quick restart does not take the first grant's token away. */
const grantCookieName = (id) => `residence_form_read_${id}`;

function readGrant(request, id) {
    const token = readCookie(request, grantCookieName(id));
    if (!token || !TOKEN_PATTERN.test(token)) throw grantRequired();
    return { id, token };
}

async function startRead(request, environment) {
    await readJsonBody(request, 1024);
    if (!isStudentReadingOn(environment)) throw unavailable();
    const repositories = createRepositories(environment);
    await requireSlot(repositories, RESIDENCE_FORM_READ_ADDRESS_LIMIT, readSender(request));
    // Asked before the browser's own limit: a student who retries while the PCs are off loses nothing.
    const estimate = await estimateOfficeRead(environment, { priority: 'other', source: await readSource(request) });
    if (!['ok', 'unknown'].includes(estimate.status)) throw unavailable();
    const knownBrowser = readCookie(request, BROWSER_COOKIE);
    const browser = TOKEN_PATTERN.test(knownBrowser ?? '') ? knownBrowser : createOpaqueSessionToken();
    await requireSlot(repositories, RESIDENCE_FORM_READ_BROWSER_LIMIT, browser);
    const grant = await createResidenceFormReadGrants(environment.DB).create();

    const toSeconds = (milliseconds) => (estimate.status === 'ok' ? Math.ceil(milliseconds / 1000) : null);
    const response = Response.json({ read: { id: grant.id, expires_in_seconds: GRANT_SECONDS,
        estimated_page_seconds: toSeconds(estimate.pageMs), estimated_wait_seconds: toSeconds(estimate.waitMs) } },
    { status: 201, headers: { 'Cache-Control': 'no-store' } });
    response.headers.append('Set-Cookie', buildCookie(request, environment, { name: grantCookieName(grant.id), value: grant.token, maxAge: GRANT_SECONDS }));
    if (browser !== knownBrowser) {
        response.headers.append('Set-Cookie', buildCookie(request, environment, { name: BROWSER_COOKIE, value: browser, maxAge: BROWSER_COOKIE_SECONDS }));
    }
    return response;
}

/** Reads the body only up to the limit, whatever its declared length says. */
async function readImage(request) {
    const chunks = [];
    let size = 0;
    const reader = request.body?.getReader();
    while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_IMAGE_BYTES) {
            await reader.cancel();
            throw tooLarge();
        }
        chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    const { width = 0, height = 0 } = readJpegSize(bytes) ?? {};
    if (Math.min(width, height) < MIN_SIDE_PX || Math.max(width, height) > MAX_SIDE_PX || width * height > MAX_PIXELS) {
        throw new ApiError(422, 'INVALID_IMAGE', 'Sayfa görüntüsü okunamadı. Bilgilerinizi yazarak devam edin.');
    }
    return bytes;
}

async function readPage(request, environment, id, pageNumber) {
    const grant = readGrant(request, id);
    if ((request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase() !== 'image/jpeg') {
        throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Sayfa JPG görüntüsü olarak gönderilmeli.');
    }
    if (Number(request.headers.get('Content-Length') || 0) > MAX_IMAGE_BYTES) throw tooLarge();
    if (!isStudentReadingOn(environment)) throw unavailable();
    const repositories = createRepositories(environment);
    const grants = createResidenceFormReadGrants(environment.DB);
    // Before the body, so one grant cannot start many uploads at once.
    const claim = await grants.claimPage(grant, pageNumber);
    if (claim === 'missing') throw grantRequired();
    if (claim === 'ended') throw cancelled();
    if (claim === 'used') throw new ApiError(409, 'FORM_READ_PAGE_USED', 'Bu sayfa zaten gönderildi.');
    await requireSlot(repositories, RESIDENCE_FORM_READ_PAGE_LIMIT, readSender(request));
    const image = await readImage(request);
    // Only valid pages count for all students together. The student may have cancelled during a slow upload.
    if (!await takeSlot(repositories, RESIDENCE_FORM_READ_GLOBAL_LIMIT)) throw unavailable();
    if (await grants.isEnded(grant)) throw cancelled();

    const jobId = await deriveReadJobId(grant, pageNumber);
    const { status, lines } = await readOfficePageLines(image, environment, {
        limitMs: READ_LIMIT_MS, priority: 'other', id: jobId, source: await readSource(request) });
    if (status === 'cancelled') throw cancelled();
    if (status === 'timeout') await cancelOfficePages([jobId], environment);
    if (status !== 'ok' && status !== 'empty') throw unavailable();
    const { isForm, fields, codeIsHandwritten, cells = null } = readScannedFormPage(lines, { findCountryCode: findCountryCodeByName, today: readIstanbulDate() });
    return { page: { is_form: isForm, fields, code_is_handwritten: codeIsHandwritten, cells: sanitizePageCells(cells) } };
}

async function endRead(request, environment, id) {
    const grant = readGrant(request, id);
    if (!await createResidenceFormReadGrants(environment.DB).end(grant)) throw grantRequired();
    await cancelOfficePages(await Promise.all(PAGE_NUMBERS.map((number) => deriveReadJobId(grant, number))), environment);
    // The cookie stays until it expires by itself, so a repeated DELETE is answered the same way.
    return { cancelled: true };
}

/**
 * Reads the first two pages of a student's residence form on the office PCs, before any application exists.
 * Nothing of the page, its text or its values is stored or logged; the answer holds only the recognised fields.
 * @param {Request} request Public same-origin request.
 * @param {object} environment Worker bindings.
 * @returns {Promise<Response|object>} Route result.
 * @throws {ApiError} When the request is refused or the page cannot be read. Unexpected errors close the route too.
 */
export async function handleResidenceFormRead(request, environment) {
    const path = new URL(request.url).pathname.slice(BASE_PATH.length);
    const [, id, page] = path.match(/^\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:\/pages\/([12]))?$/) ?? [];
    if (path !== '' && !id) throw new ApiError(404, 'NOT_FOUND', 'İstenen kaynak bulunamadı.');
    requireMethod(request, id && !page ? 'DELETE' : 'POST');
    requireSameOrigin(request);
    try {
        if (!id) return await startRead(request, environment);
        return page ? await readPage(request, environment, id, Number(page)) : await endRead(request, environment, id);
    } catch (error) {
        // For example a failing rate limiter: refuse instead of reading without a limit, and give no detail.
        throw error instanceof ApiError ? error : unavailable();
    }
}
