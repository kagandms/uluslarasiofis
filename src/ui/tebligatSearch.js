import { createTebligatResultCard } from './tebligatResultRenderer.js';
import { currentIstanbulYear } from '../shared/istanbulYear.js';

/** Oldest year the Tebliğ archive offers in the year list. */
const FIRST_TEBLIGAT_YEAR = 2024;

/**
 * Fills the Tebliğ year list from the current Istanbul year down to FIRST_TEBLIGAT_YEAR, newest first and selected,
 * so a new year appears on 1 January without a code change.
 * @param {HTMLSelectElement} select Year select element.
 * @param {Date} [now] Current time (tests inject a fixed date).
 */
export function populateTebligatYearOptions(select, now = new Date()) {
    const document = select.ownerDocument;
    const current = Math.max(FIRST_TEBLIGAT_YEAR, currentIstanbulYear(now));
    const options = [];
    for (let year = current; year >= FIRST_TEBLIGAT_YEAR; year -= 1) {
        const option = document.createElement('option');
        option.value = String(year);
        option.textContent = String(year);
        option.selected = year === current;
        options.push(option);
    }
    select.replaceChildren(...options);
    select.value = String(current);
}

const CLOUD_SYNC_TIMEOUT_MS = 90_000;
const CLOUD_SYNC_PROGRESS_INTERVAL_MS = 1_000;
const SEARCH_SHEET_LIMIT = 16;
const TEBLIGAT_CACHE_KEY = 'tebligat_excel_cache_v2';
const TEBLIGAT_CACHE_SYNC_KEY = 'tebligat_last_sync_time_v2';

// In-Memory Normalized Cache for 0 ms Instant Search
let inMemoryCache = [];
let inMemoryCacheStorage = null;

function resolveStorage(customStorage) {
    if (customStorage) return customStorage;
    try {
        if (globalThis.localStorage && typeof globalThis.localStorage.getItem === 'function') {
            return globalThis.localStorage;
        }
    } catch {
        // Ignore unavailable global localStorage in Node test environments.
    }
    try {
        if (globalThis.window?.localStorage && typeof globalThis.window.localStorage.getItem === 'function') {
            return globalThis.window.localStorage;
        }
    } catch {
        // Ignore unavailable window.localStorage.
    }
    return null;
}

function resolveFetcher(customFetcher) {
    if (typeof customFetcher === 'function') return customFetcher;
    if (typeof globalThis.fetch === 'function') return globalThis.fetch.bind(globalThis);
    if (typeof globalThis.window?.fetch === 'function') return globalThis.window.fetch.bind(globalThis.window);
    return null;
}

function readLocalMark(uniqueId, storage) {
    if (!storage) return false;
    try {
        return storage.getItem(`tebligat_marked_${uniqueId}`) === 'true';
    } catch {
        return false;
    }
}

function writeLocalMark(uniqueId, marked, storage) {
    if (!storage) return;
    try {
        const key = `tebligat_marked_${uniqueId}`;
        if (marked) {
            storage.setItem(key, 'true');
        } else {
            storage.removeItem(key);
        }
    } catch {
        // Ignore storage quota or security errors.
    }
}

function parseDateStr(sayfaStr) {
    if (!sayfaStr) return 0;
    const isoMatch = String(sayfaStr).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (isoMatch) return Number(isoMatch[1]) * 10000 + Number(isoMatch[2]) * 100 + Number(isoMatch[3]);
    const match = String(sayfaStr).match(/(\d{2})\.(\d{2})(?:\.(\d{4}))?/);
    if (!match) return 0;
    const d = parseInt(match[1], 10);
    const m = parseInt(match[2], 10);
    const y = match[3] ? parseInt(match[3], 10) : new Date().getFullYear();
    return y * 10000 + m * 100 + d;
}

export function getSheetYear(sheetName) {
    if (!sheetName) return String(new Date().getFullYear());
    const match = String(sheetName).match(/(?:^|\.)(\d{4})(?:$|\.|-)/);
    return match ? match[1] : String(new Date().getFullYear());
}

export function foldText(str) {
    if (!str) return '';
    return String(str)
        .toLocaleUpperCase('tr-TR')
        .replace(/İ/g, 'I')
        .replace(/Ç/g, 'C')
        .replace(/Ş/g, 'S')
        .replace(/Ğ/g, 'G')
        .replace(/Ü/g, 'U')
        .replace(/Ö/g, 'O')
        .replace(/[^A-Z0-9]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

export function getNewestSheetNames(records, year, limit = SEARCH_SHEET_LIMIT) {
    const sheetDates = new Map();
    for (const record of records || []) {
        const sheetName = String(record?.sayfa || '').trim();
        if (!sheetName || getSheetYear(sheetName) !== String(year)) continue;
        const dateValue = parseDateStr(sheetName);
        if (dateValue > 0) sheetDates.set(sheetName, dateValue);
    }

    return new Set(
        [...sheetDates.entries()]
            .sort((left, right) => right[1] - left[1])
            .slice(0, Math.max(0, limit))
            .map(([sheetName]) => sheetName)
    );
}

export function fastLevenshtein(a, b, maxDist = 2) {
    const la = a.length;
    const lb = b.length;
    if (Math.abs(la - lb) > maxDist) return maxDist + 1;
    if (la === 0) return lb;
    if (lb === 0) return la;

    let prev = new Int32Array(lb + 1);
    let curr = new Int32Array(lb + 1);

    for (let j = 0; j <= lb; j++) prev[j] = j;

    for (let i = 1; i <= la; i++) {
        curr[0] = i;
        let minInRow = curr[0];
        const ca = a.charCodeAt(i - 1);

        for (let j = 1; j <= lb; j++) {
            const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
            const ins = prev[j] + 1;
            const del = curr[j - 1] + 1;
            const sub = prev[j - 1] + cost;
            let val = ins < del ? (ins < sub ? ins : sub) : (del < sub ? del : sub);
            curr[j] = val;
            if (val < minInRow) minInRow = val;
        }

        if (minInRow > maxDist) return maxDist + 1;
        const tmp = prev;
        prev = curr;
        curr = tmp;
    }

    return prev[lb];
}

function evaluateNameMatch(record, queryUpper, queryFolded, queryTokens) {
    if (record._upperName.includes(queryUpper)) {
        return { isMatch: true, isExact: true, score: 100 };
    }
    if (record._foldedName.includes(queryFolded)) {
        return { isMatch: true, isExact: true, score: 95 };
    }

    if (!queryFolded || queryFolded.length < 3 || queryTokens.length === 0) {
        return { isMatch: false, isExact: false, score: 0 };
    }

    const candTokens = record._foldedTokens;
    if (!candTokens || candTokens.length === 0) {
        return { isMatch: false, isExact: false, score: 0 };
    }

    let totalEditDist = 0;
    const usedCandIndices = new Set();

    for (let q = 0; q < queryTokens.length; q++) {
        const qTok = queryTokens[q];
        let bestDistForToken = 999;
        let bestCandIdx = -1;

        for (let c = 0; c < candTokens.length; c++) {
            if (usedCandIndices.has(c)) continue;
            const cTok = candTokens[c];

            if (cTok === qTok) {
                bestDistForToken = 0;
                bestCandIdx = c;
                break;
            }
            if (qTok.length >= 3 && cTok.startsWith(qTok)) {
                bestDistForToken = 0;
                bestCandIdx = c;
                break;
            }

            const maxAllowed = qTok.length >= 6 ? 2 : (qTok.length >= 3 ? 1 : 0);
            if (maxAllowed > 0) {
                const dist = fastLevenshtein(qTok, cTok, maxAllowed);
                if (dist <= maxAllowed && dist < bestDistForToken) {
                    bestDistForToken = dist;
                    bestCandIdx = c;
                }
            }
        }

        if (bestCandIdx !== -1) {
            usedCandIndices.add(bestCandIdx);
            totalEditDist += bestDistForToken;
        } else {
            return { isMatch: false, isExact: false, score: 0 };
        }
    }

    return {
        isMatch: true,
        isExact: false,
        score: Math.max(40, 85 - (totalEditDist * 15))
    };
}

export function normalizeRecord(r, storage = resolveStorage()) {
    const rawIsim = r?.isim ? String(r.isim) : '';
    const rawSayfa = r?.sayfa ? String(r.sayfa) : '';
    const rawNo = r?.no !== undefined && r?.no !== null ? String(r.no) : '';
    const uniqueId = `${rawSayfa}-${rawIsim}-${rawNo}`;
    const isMarkedLocally = readLocalMark(uniqueId, storage);
    const isMarked = Boolean(r?.isMarked || r?.isaretli || isMarkedLocally);
    const folded = foldText(rawIsim);

    return {
        ...r,
        sayfa: rawSayfa,
        isim: rawIsim,
        no: rawNo,
        isaretli: isMarked,
        isMarked: isMarked,
        _uniqueId: uniqueId,
        _upperName: rawIsim.toLocaleUpperCase('tr-TR'),
        _foldedName: folded,
        _foldedTokens: folded.split(' ').filter(Boolean),
        _dateVal: parseDateStr(rawSayfa),
        _year: getSheetYear(rawSayfa),
        _noNum: parseInt(rawNo, 10) || 0
    };
}

export function loadCacheIntoMemory(storage = resolveStorage()) {
    inMemoryCacheStorage = storage;
    try {
        const cachedStr = storage?.getItem(TEBLIGAT_CACHE_KEY);
        if (cachedStr) {
            const rawArr = JSON.parse(cachedStr);
            if (Array.isArray(rawArr)) {
                inMemoryCache = rawArr.map((record) => normalizeRecord(record, storage));
                return inMemoryCache.length;
            }
        }
    } catch (e) {
        console.error('Failed to load in-memory tebligat cache:', e);
    }
    inMemoryCache = [];
    return 0;
}

function matchCachedRecords(records, query, year) {
    const trimmed = String(query || '').trim();
    if (trimmed.length < 2 || !Array.isArray(records) || records.length === 0) {
        return [];
    }

    const targetYear = String(year);
    const queryUpper = trimmed.toLocaleUpperCase('tr-TR');
    const queryFolded = foldText(trimmed);
    const queryTokens = queryFolded.split(' ').filter(Boolean);
    const searchableSheetNames = getNewestSheetNames(records, targetYear);
    const exactMatches = [];
    const fuzzyMatches = [];

    for (let i = 0; i < records.length; i += 1) {
        const item = records[i];
        if (item._year !== targetYear || !searchableSheetNames.has(item.sayfa)) continue;

        const matchResult = evaluateNameMatch(item, queryUpper, queryFolded, queryTokens);
        if (matchResult.isMatch) {
            if (matchResult.isExact) {
                exactMatches.push({ ...item, _isFuzzy: false, _score: matchResult.score });
            } else {
                fuzzyMatches.push({ ...item, _isFuzzy: true, _score: matchResult.score });
            }
        }
    }

    exactMatches.sort((a, b) => (b._dateVal - a._dateVal) || (b._noNum - a._noNum));
    fuzzyMatches.sort((a, b) => (b._score - a._score) || (b._dateVal - a._dateVal));
    return [...exactMatches, ...fuzzyMatches];
}

export function dedupeAndSortTebligatRecords(records) {
    const uniqueResults = [];
    const seen = new Set();
    for (const record of records || []) {
        const key = `${record.sayfa}_${record.no}`;
        if (seen.has(key)) continue;
        seen.add(key);
        uniqueResults.push(record);
    }

    return uniqueResults.sort((left, right) => {
        const isFuzzyLeft = Boolean(left._isFuzzy);
        const isFuzzyRight = Boolean(right._isFuzzy);
        if (isFuzzyLeft !== isFuzzyRight) return isFuzzyLeft ? 1 : -1;
        if (isFuzzyLeft && isFuzzyRight && left._score !== right._score) {
            return (right._score || 0) - (left._score || 0);
        }
        const dateLeft = left._dateVal ?? parseDateStr(left.sayfa);
        const dateRight = right._dateVal ?? parseDateStr(right.sayfa);
        if (dateRight !== dateLeft) return dateRight - dateLeft;
        const numberLeft = left._noNum ?? (parseInt(left.no, 10) || 0);
        const numberRight = right._noNum ?? (parseInt(right.no, 10) || 0);
        return numberRight - numberLeft;
    });
}

function normalizeNetworkRecord(apiRes, queryUpper, queryFolded, queryTokens, storage) {
    const norm = normalizeRecord(apiRes, storage);
    const matchRes = evaluateNameMatch(norm, queryUpper, queryFolded, queryTokens);
    norm._isFuzzy = !matchRes.isExact;
    norm._score = matchRes.score || 100;
    return norm;
}

/**
 * Searches the in-memory tebligat cache for the given query and calendar year.
 * Loads `localStorage` cache into memory when empty or when bound to a different storage instance.
 * @param {string} query Search query string.
 * @param {string|number} [year] Target calendar year.
 * @param {{ storage?: Storage }} [options]
 * @returns {{ ready: boolean, records: Array<object> }}
 */
export function searchTebligatLocal(query, year = new Date().getFullYear(), { storage = resolveStorage() } = {}) {
    if (inMemoryCache.length === 0 || (storage && inMemoryCacheStorage !== storage)) {
        loadCacheIntoMemory(storage);
    }
    if (inMemoryCache.length === 0) {
        return { ready: false, records: [] };
    }

    const matched = matchCachedRecords(inMemoryCache, query, year);
    const ordered = dedupeAndSortTebligatRecords(matched);
    const records = ordered.map((record) => {
        const isMarked = Boolean(record.isMarked || record.isaretli || readLocalMark(record._uniqueId, storage));
        return isMarked === record.isMarked
            ? record
            : { ...record, isaretli: isMarked, isMarked };
    });
    return { ready: true, records };
}

/**
 * Filters and normalizes live `/api/search-tebligat` records using the same year filter and ranking as the screen.
 * @param {Array<object>} rawResults Raw network results.
 * @param {string} query Search query string.
 * @param {string|number} [year] Target calendar year.
 * @param {{ storage?: Storage }} [options]
 * @returns {Array<object>}
 */
export function filterAndNormalizeNetworkTebligat(
    rawResults,
    query,
    year = new Date().getFullYear(),
    { storage = resolveStorage() } = {}
) {
    const trimmed = String(query || '').trim();
    const targetYear = String(year);
    const queryUpper = trimmed.toLocaleUpperCase('tr-TR');
    const queryFolded = foldText(trimmed);
    const queryTokens = queryFolded.split(' ').filter(Boolean);
    const matched = [];

    for (const apiRes of rawResults || []) {
        if (getSheetYear(apiRes?.sayfa) !== targetYear) continue;
        matched.push(normalizeNetworkRecord(apiRes, queryUpper, queryFolded, queryTokens, storage));
    }

    return dedupeAndSortTebligatRecords(matched);
}

function extractTebligatDate(record, sheet) {
    const rawDate = record?.tarih ?? record?.date ?? null;
    if (typeof rawDate === 'string' && rawDate.trim().length > 0) {
        return rawDate.trim();
    }
    const isoMatch = sheet.match(/\b(\d{4}-\d{2}-\d{2})\b/);
    if (isoMatch) return isoMatch[1];
    const dotMatch = sheet.match(/\b(\d{2}\.\d{2}\.\d{4})\b/);
    if (dotMatch) return dotMatch[1];
    const shortDotMatch = sheet.match(/\b(\d{2}\.\d{2})\b/);
    if (shortDotMatch) return shortDotMatch[1];
    return null;
}

/**
 * Purely maps a tebligat record into the Topi chat card item shape.
 * @param {object} record Tebligat record from cache or network search.
 * @returns {{ name: string, sheet: string, number: string, date: string|null, marked: boolean, ref: { sayfa: string, isim: string, no: string } }}
 */
export function toTopiTebligatItem(record) {
    const rawIsim = record?.isim ?? record?.name ?? '';
    const rawSayfa = record?.sayfa ?? record?.sheet ?? '';
    const rawNo = record?.no !== undefined && record?.no !== null
        ? record.no
        : record?.number;
    const isim = String(rawIsim);
    const sayfa = String(rawSayfa);
    const no = rawNo !== undefined && rawNo !== null ? String(rawNo) : '';
    const sheet = sayfa.trim();

    return {
        name: isim.trim(),
        sheet,
        number: no.trim(),
        date: extractTebligatDate(record, sheet),
        marked: Boolean(record?.isMarked || record?.isaretli || record?.marked),
        ref: { sayfa, isim, no }
    };
}

function extractRecordRef(record) {
    const source = record?.ref && typeof record.ref === 'object' ? record.ref : record;
    const sayfa = source?.sayfa ?? source?.sheet ?? '';
    const isim = source?.isim ?? source?.name ?? '';
    const rawNo = source?.no !== undefined && source?.no !== null
        ? source.no
        : source?.number;
    return {
        sayfa: String(sayfa),
        isim: String(isim),
        no: rawNo !== undefined && rawNo !== null ? String(rawNo) : ''
    };
}

async function mutateTebligatMark(record, { targetMarked, endpoint, storage, fetcher }) {
    const { sayfa, isim, no } = extractRecordRef(record);
    if (!sayfa || !isim) return false;

    const uniqueId = `${sayfa}-${isim}-${no || ''}`;
    writeLocalMark(uniqueId, targetMarked, storage);
    const memItem = inMemoryCache.find((entry) => entry._uniqueId === uniqueId);
    if (memItem) {
        memItem.isaretli = targetMarked;
        memItem.isMarked = targetMarked;
    }

    try {
        if (!fetcher) throw new Error('NO_FETCHER');
        const response = await fetcher(endpoint, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ sayfa, isim, no })
        });
        const data = await response.json();
        if (response.ok && data?.success === true) {
            return true;
        }
        throw new Error('TEBLIGAT_MARK_FAILED');
    } catch {
        writeLocalMark(uniqueId, !targetMarked, storage);
        if (memItem) {
            memItem.isaretli = !targetMarked;
            memItem.isMarked = !targetMarked;
        }
        return false;
    }
}

/**
 * Optimistically marks a tebligat record locally and posts `/api/update-tebligat`, rolling back on failure.
 * @param {object} record Tebligat record or ref `{ sayfa, isim, no }`.
 * @param {{ storage?: Storage, fetcher?: typeof fetch }} [options]
 * @returns {Promise<boolean>}
 */
export function markTebligatRecord(record, { storage = resolveStorage(), fetcher = resolveFetcher() } = {}) {
    return mutateTebligatMark(record, {
        targetMarked: true,
        endpoint: '/api/update-tebligat',
        storage,
        fetcher
    });
}

/**
 * Optimistically unmarks a tebligat record locally and posts `/api/unmark-tebligat`, rolling back on failure.
 * @param {object} record Tebligat record or ref `{ sayfa, isim, no }`.
 * @param {{ storage?: Storage, fetcher?: typeof fetch }} [options]
 * @returns {Promise<boolean>}
 */
export function unmarkTebligatRecord(record, { storage = resolveStorage(), fetcher = resolveFetcher() } = {}) {
    return mutateTebligatMark(record, {
        targetMarked: false,
        endpoint: '/api/unmark-tebligat',
        storage,
        fetcher
    });
}

function readLastSyncTime() {
    return Number.parseInt(resolveStorage()?.getItem(TEBLIGAT_CACHE_SYNC_KEY) || '0', 10);
}

/**
 * Describes the saved copy by when it was fetched, without claiming it is current.
 * @param {number} count Saved record count.
 * @param {number} syncedAt Last successful sync as epoch milliseconds, or 0.
 * @returns {string} Turkish status text.
 */
export function describeSavedTebligatCopy(count, syncedAt) {
    const when = syncedAt > 0
        ? new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Istanbul' }).format(syncedAt)
        : 'bilinmiyor';
    return `Bulut verisi: kayıtlı kopya (${count} kayıt, son güncelleme: ${when})`;
}

export function initTebligatSearch() {
    const toggleBtn = document.getElementById('tebligat-search-toggle');
    const searchBody = document.getElementById('tebligat-search-body');
    const searchInput = document.getElementById('tebligat-search-input');
    const yearSelect = document.getElementById('tebligat-year-select');
    const searchResults = document.getElementById('tebligat-search-results');
    const clearBtn = document.getElementById('tebligat-search-clear');

    if (!toggleBtn || !searchBody || !searchInput || !searchResults) return;
    if (yearSelect) populateTebligatYearOptions(yearSelect);

    toggleBtn.addEventListener('click', () => {
        const isHidden = searchBody.style.display === 'none';
        searchBody.style.display = isHidden ? 'block' : 'none';
        
        const hint = document.getElementById('tebligat-search-hint');
        if (hint) {
            hint.style.display = isHidden ? 'none' : 'inline';
        }
        
        // Ok yönünü değiştir
        const icon = toggleBtn.querySelector('.toggle-icon');
        if (icon) {
            icon.style.transform = isHidden ? 'rotate(180deg)' : 'rotate(0deg)';
        }

        if (isHidden) {
            searchInput.focus();
        } else {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }
    });

    const selectedYear = () => yearSelect?.value || String(currentIstanbulYear());

    // --- CLOUD SYNC CACHE MANTIĞI ---
    const btnSyncCloud = document.getElementById('btn-sync-cloud');
    const cacheStatusText = document.getElementById('cache-status-text');

    // Sayfa açıldığında önbelleği belleğe al ve durum metnini güncelle
    let cachedCount = loadCacheIntoMemory();
    if (cacheStatusText) {
        if (cachedCount > 0) {
            cacheStatusText.textContent = describeSavedTebligatCopy(cachedCount, readLastSyncTime());
        } else {
            cacheStatusText.innerHTML = `Bulut verisi: <span style="color: var(--text-secondary);">Henüz güncellenmedi.</span>`;
        }
    }

    let isSyncing = false;

    async function syncTebligatDatabase({ isManual = false } = {}) {
        if (isSyncing) return;
        isSyncing = true;

        const syncController = new AbortController();
        const syncStartedAt = performance.now();
        const syncTimeoutId = window.setTimeout(
            () => syncController.abort(),
            CLOUD_SYNC_TIMEOUT_MS
        );
        let syncProgressId = null;
        let originalHtml = '';

        if (isManual && btnSyncCloud) {
            originalHtml = btnSyncCloud.innerHTML;
            btnSyncCloud.innerHTML = '<div class="spinner" style="width: 14px; height: 14px; border-width: 2px;"></div> İndiriliyor...';
            btnSyncCloud.disabled = true;

            syncProgressId = window.setInterval(() => {
                const elapsedSeconds = Math.floor((performance.now() - syncStartedAt) / 1000);
                if (cacheStatusText) {
                    cacheStatusText.innerHTML = `<span style="color: var(--accent);"><div class="spinner" style="width:12px; height:12px; border-width: 2px; display: inline-block; vertical-align: middle; margin-right: 5px;"></div> Bulut verisi indiriliyor (${elapsedSeconds} sn)...</span>`;
                }
            }, CLOUD_SYNC_PROGRESS_INTERVAL_MS);

            if (cacheStatusText) {
                cacheStatusText.innerHTML = `<span style="color: var(--accent);"><div class="spinner" style="width:12px; height:12px; border-width: 2px; display: inline-block; vertical-align: middle; margin-right: 5px;"></div> Bulut verisi indiriliyor (0 sn)...</span>`;
            }
        } else if (cacheStatusText) {
            const curCount = inMemoryCache.length;
            cacheStatusText.innerHTML = `<span style="color: var(--accent); font-size: 0.85rem;"><div class="spinner" style="width:11px; height:11px; border-width: 2px; display: inline-block; vertical-align: middle; margin-right: 4px;"></div> Arka planda eşitleniyor... ${curCount > 0 ? `(${curCount} kayıt)` : ''}</span>`;
        }

        try {
            const response = await fetch('/api/get-all-tebligat', { signal: syncController.signal });
            const data = await response.json();

            if (response.ok && Array.isArray(data.results)) {
                const allCachedRows = data.results;
                localStorage.setItem(TEBLIGAT_CACHE_KEY, JSON.stringify(allCachedRows));
                localStorage.setItem(TEBLIGAT_CACHE_SYNC_KEY, String(Date.now()));
                const newCount = loadCacheIntoMemory();
                cachedCount = newCount;

                if (cacheStatusText) {
                    cacheStatusText.innerHTML = `Bulut verisi: <span style="color: var(--success); font-weight: bold;">Güncel (${newCount} Kayıt)</span>`;
                }
                if (isManual && window.showToast) {
                    window.showToast('Veritabanı başarıyla cihazınıza senkronize edildi!', 'success');
                }

                if (searchInput && searchInput.value.trim().length >= 2) {
                    runSearch();
                }
            } else {
                throw new Error('SYNC_FAILED');
            }
        } catch (err) {
            const isTimeout = err.name === 'AbortError';
            if (cacheStatusText) {
                const currentCount = inMemoryCache.length;
                if (currentCount > 0) {
                    cacheStatusText.textContent = `Yenilenemedi. ${describeSavedTebligatCopy(currentCount, readLastSyncTime())}`;
                } else {
                    cacheStatusText.textContent = isTimeout
                        ? 'Senkronizasyon zaman sınırını aştı. Yerel kayıtlar kullanılabilir.'
                        : 'Senkronizasyon tamamlanamadı. Tekrar deneyin; yerel kayıtlar kullanılabilir.';
                }
            }
            if (isManual && window.showToast) {
                const message = isTimeout
                    ? 'Bulut verisi zamanında alınamadı. Yerel kayıtlar kullanılabilir.'
                    : 'Bulut verisi eşitlenemedi. Lütfen tekrar deneyin.';
                window.showToast(message, 'error');
            }
        } finally {
            window.clearTimeout(syncTimeoutId);
            if (syncProgressId) window.clearInterval(syncProgressId);
            if (isManual && btnSyncCloud) {
                btnSyncCloud.innerHTML = originalHtml;
                btnSyncCloud.disabled = false;
            }
            isSyncing = false;
        }
    }

    if (btnSyncCloud) {
        btnSyncCloud.addEventListener('click', () => {
            void syncTebligatDatabase({ isManual: true });
        });
    }

    // Yetkili giriş yaptığında arka planda otomatik senkronizasyon (son eşitlemeden 3 dk geçmişse veya önbellek boşsa)
    const lastSyncTimestamp = parseInt(localStorage.getItem(TEBLIGAT_CACHE_SYNC_KEY) || '0', 10);
    const isCacheStale = (Date.now() - lastSyncTimestamp > 3 * 60 * 1000) || cachedCount === 0;
    if (isCacheStale) {
        window.setTimeout(() => {
            void syncTebligatDatabase({ isManual: false }).catch(() => {});
        }, 800);
    }

    // Tebliğ sekmesine geçildiğinde gerekiyorsa arka planda tazele
    document.addEventListener('workspace:view-changed', (event) => {
        if (event.detail?.viewName === 'teblig') {
            const lastSync = parseInt(localStorage.getItem(TEBLIGAT_CACHE_SYNC_KEY) || '0', 10);
            if (Date.now() - lastSync > 5 * 60 * 1000) {
                void syncTebligatDatabase({ isManual: false }).catch(() => {});
            }
        }
    });
    // --- CLOUD SYNC BİTTİ ---

    // 1. Skeleton Animasyonu için CSS Ekle (Eğer yoksa)
    if (!document.getElementById('tebligat-skeleton-styles')) {
        const style = document.createElement('style');
        style.id = 'tebligat-skeleton-styles';
        style.innerHTML = `
            @keyframes shimmer {
                0% { background-position: -468px 0; }
                100% { background-position: 468px 0; }
            }
            .skeleton-box {
                background: #f6f7f8;
                background-image: linear-gradient(to right, #f6f7f8 0%, #edeef1 20%, #f6f7f8 40%, #f6f7f8 100%);
                background-repeat: no-repeat;
                background-size: 800px 104px; 
                animation-duration: 1.2s;
                animation-fill-mode: forwards; 
                animation-iteration-count: infinite;
                animation-name: shimmer;
                animation-timing-function: linear;
            }
            body.dark-mode .skeleton-box {
                background: rgba(255,255,255,0.05);
                background-image: linear-gradient(to right, rgba(255,255,255,0.05) 0%, rgba(255,255,255,0.1) 20%, rgba(255,255,255,0.05) 40%, rgba(255,255,255,0.05) 100%);
            }
        `;
        document.head.appendChild(style);
    }

    const skeletonHTML = `
        <div style="background: var(--bg-color); border: 1px solid var(--border-color); border-radius: 8px; padding: 12px; margin-bottom: 10px; display: flex; flex-direction: column; gap: 8px;">
            <div class="skeleton-box" style="height: 20px; width: 60%; border-radius: 4px;"></div>
            <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 4px;">
                <div class="skeleton-box" style="height: 16px; width: 30%; border-radius: 4px;"></div>
                <div class="skeleton-box" style="height: 24px; width: 25%; border-radius: 12px;"></div>
            </div>
        </div>
    `;

    let networkDebounceTimeout;
    let networkAbortController;

    const appendSearchStatus = (message, isError, isLoading = false) => {
        const status = document.createElement('div');
        status.setAttribute('role', isError ? 'alert' : 'status');
        status.style.cssText = `text-align: center; padding: 10px; font-size: 0.85rem; color: ${isError ? '#e67e22' : 'var(--text-secondary)'};`;
        status.textContent = message;
        if (isLoading) {
            const spinner = document.createElement('span');
            spinner.className = 'spinner';
            spinner.style.cssText = 'width: 12px; height: 12px; border-width: 2px; display: inline-block; margin-right: 6px; vertical-align: middle;';
            status.prepend(spinner);
        }
        searchResults.append(status);
    };

    const renderResults = (resultsArray, isFinal = false, hasError = false, currentQuery = '') => {
        searchResults.replaceChildren();
        if (resultsArray.length === 0) {
            if (isFinal) {
                appendSearchStatus(hasError
                    ? 'Canlı arama şu anda yapılamıyor. Lütfen tekrar deneyin.'
                    : 'Sonuç bulunamadı.', hasError);
                return;
            }
            if (!hasError) appendSearchStatus('Sunucuda aranıyor...', false, true);
            return;
        }

        const orderedResults = dedupeAndSortTebligatRecords(resultsArray);
        const storage = resolveStorage();
        const query = currentQuery || searchInput.value.trim();
        for (const record of orderedResults) {
            const uniqueId = record._uniqueId || `${record.sayfa}-${record.isim}-${record.no || ''}`;
            const isMarkedLocally = readLocalMark(uniqueId, storage);
            searchResults.append(createTebligatResultCard({
                document,
                record,
                query,
                isMarked: Boolean(record.isMarked || record.isaretli || isMarkedLocally)
            }));
        }

        if (hasError) appendSearchStatus('Canlı sunucuya ulaşılamadı. Yerel önbellekteki kayıtlar gösteriliyor.', true);
        else if (!isFinal) appendSearchStatus('Sunucuda yeni kayıtlar taranıyor...', false, true);
    };

    // 0 ms Anlık Arama ve Arka Plan Canlı Sorgusu
    const runSearch = () => {
        const query = searchInput.value.trim();
        const queryUpper = query.toLocaleUpperCase('tr-TR');

        if (clearBtn) {
            clearBtn.style.display = query.length > 0 ? 'flex' : 'none';
        }

        clearTimeout(networkDebounceTimeout);
        if (networkAbortController) {
            networkAbortController.abort();
        }

        if (query.length < 2) {
            searchResults.innerHTML = '';
            return;
        }

        const currYear = selectedYear();
        const queryFolded = foldText(query);
        const queryTokens = queryFolded.split(' ').filter(Boolean);

        // 1. ADIM (0 ms - ANINDA): Bellek İçi RAM İndeksinden Tara (Tam ve Benzer Eşleşmeler)
        const localMatches = matchCachedRecords(inMemoryCache, query, currYear);

        // Yerel sonuç varsa ANINDA ekrana bas (İskelet animasyonu gösterme!)
        if (localMatches.length > 0) {
            renderResults(localMatches, false, null, query);
        } else if (inMemoryCache.length === 0) {
            // Sadece yerel veri hiç indirilmemişse iskelet göster
            searchResults.innerHTML = skeletonHTML.repeat(3);
        } else {
            // Önbellek var ama bu isimde kayıt yok; sunucu aranıyor bilgisi ver
            renderResults([], false, null, query);
        }

        // 2. ADIM (250 ms Debounced): Arka Planda Canlı Sunucu Kontrolü
        const searchController = new AbortController();
        networkAbortController = searchController;
        networkDebounceTimeout = setTimeout(async () => {
            try {
                const response = await fetch(`/api/search-tebligat?q=${encodeURIComponent(query)}&year=${encodeURIComponent(currYear)}`, {
                    signal: searchController.signal
                });
                const data = await response.json();
                if (searchController.signal.aborted || networkAbortController !== searchController) return;

                if (!response.ok || !Array.isArray(data.results)) throw new Error('SEARCH_FAILED');

                if (data.results.length > 0) {
                    const combined = [...localMatches];
                    const seenKeys = new Set(localMatches.map(m => m.sayfa + '_' + m.no));

                    for (const apiRes of data.results) {
                        if (getSheetYear(apiRes.sayfa) === currYear) {
                            const key = apiRes.sayfa + '_' + apiRes.no;
                            if (!seenKeys.has(key)) {
                                seenKeys.add(key);
                                const norm = normalizeNetworkRecord(apiRes, queryUpper, queryFolded, queryTokens, resolveStorage());
                                combined.push(norm);
                                inMemoryCache.push(norm); // Gelecek aramalar için belleğe ekle
                            }
                        }
                    }

                    renderResults(combined, true, null, query);
                } else {
                    renderResults(localMatches, true, null, query);
                }
            } catch (err) {
                if (err.name === 'AbortError' || searchController.signal.aborted || networkAbortController !== searchController) return;
                renderResults(localMatches, true, true, query);
            }
        }, 250);
    };

    // Otomatik Büyük Harf Dönüşümü (Türkçe uyumlu: i -> İ, ı -> I) + İmleç Pozisyonunu Koruma
    searchInput.addEventListener('input', () => {
        const rawVal = searchInput.value;
        const upperVal = rawVal.toLocaleUpperCase('tr-TR');
        
        if (rawVal !== upperVal) {
            const start = searchInput.selectionStart;
            const end = searchInput.selectionEnd;
            searchInput.value = upperVal;
            if (start !== null && end !== null) {
                searchInput.setSelectionRange(start, end);
            }
        }
        
        runSearch();
    });

    if (clearBtn) {
        clearBtn.addEventListener('click', () => {
            searchInput.value = '';
            clearBtn.style.display = 'none';
            searchResults.innerHTML = '';
            clearTimeout(networkDebounceTimeout);
            if (networkAbortController) {
                networkAbortController.abort();
            }
            searchInput.focus();
        });
    }

    if (yearSelect) {
        yearSelect.addEventListener('change', () => {
            if (searchInput.value.trim().length >= 2) {
                runSearch();
            }
        });
    }

    // Delegasyon ile işaretleme butonlarını dinle
    searchResults.addEventListener('click', async (e) => {
        const btn = e.target.closest('.btn-mark-tebligat');
        if (!btn) return;
        if (btn.disabled || btn.classList.contains('marked')) return;

        const card = btn.closest('.tebligat-result-card');
        if (!card) return;

        const sayfa = card.dataset.sayfa;
        const isim = card.dataset.isim;
        const no = card.dataset.no;

        const originalHtml = btn.innerHTML;
        const originalBg = btn.style.backgroundColor;
        const originalColor = btn.style.color;
        const originalBorder = btn.style.borderColor;
        const originalCursor = btn.style.cursor;

        // Anlık (İyimser) durum güncellemesi: milisaniyesinde işaretlendiye geç
        btn.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none"><polyline points="20 6 9 17 4 12"></polyline></svg> İşaretlendi';
        btn.style.backgroundColor = 'rgba(39, 174, 96, 0.1)';
        btn.style.color = '#27ae60';
        btn.style.borderColor = '#27ae60';
        btn.style.cursor = 'default';
        btn.classList.add('marked');
        btn.disabled = true;

        const unmarkBtn = card.querySelector('.btn-unmark-tebligat');
        if (unmarkBtn) {
            unmarkBtn.style.display = 'flex';
        }

        const succeeded = await markTebligatRecord({ sayfa, isim, no });
        if (succeeded) {
            if (window.showToast) {
                window.showToast('E-Tablo güncellendi (İsim yeşil oldu, C kolonuna tarih yazıldı).', 'success');
            }
            return;
        }

        // Hata durumunda geri al
        btn.innerHTML = originalHtml;
        btn.style.backgroundColor = originalBg;
        btn.style.color = originalColor;
        btn.style.borderColor = originalBorder;
        btn.style.cursor = originalCursor;
        btn.classList.remove('marked');
        btn.disabled = false;
        if (unmarkBtn) {
            unmarkBtn.style.display = 'none';
        }
        if (window.showToast) {
            window.showToast('İşaretleme tamamlanamadı. Tekrar deneyin.', 'error');
        } else {
            alert('İşaretleme tamamlanamadı. Lütfen tekrar deneyin.');
        }
    });

    // Delegasyon ile işareti kaldırma butonlarını dinle
    searchResults.addEventListener('click', async (e) => {
        const btn = e.target.closest('.btn-unmark-tebligat');
        if (!btn) return;
        if (btn.disabled) return;

        const card = btn.closest('.tebligat-result-card');
        if (!card) return;

        const sayfa = card.dataset.sayfa;
        const isim = card.dataset.isim;
        const no = card.dataset.no;

        const markBtn = card.querySelector('.btn-mark-tebligat');

        // Anlık (İyimser) durum güncellemesi: milisaniyesinde kaldır butonunu gizle ve İşaretle butonunu aktifleştir
        btn.style.display = 'none';
        if (markBtn) {
            markBtn.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg> İşaretle';
            markBtn.style.backgroundColor = 'transparent';
            markBtn.style.color = 'var(--text-secondary)';
            markBtn.style.borderColor = 'var(--card-border)';
            markBtn.style.cursor = 'pointer';
            markBtn.classList.remove('marked');
            markBtn.disabled = false;
        }

        const succeeded = await unmarkTebligatRecord({ sayfa, isim, no });
        if (succeeded) {
            if (window.showToast) {
                window.showToast('İşaret başarıyla kaldırıldı.', 'success');
            }
            return;
        }

        // Hata durumunda geri al (tekrar işaretli hale getir)
        btn.style.display = 'flex';
        if (markBtn) {
            markBtn.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none"><polyline points="20 6 9 17 4 12"></polyline></svg> İşaretlendi';
            markBtn.style.backgroundColor = 'rgba(39, 174, 96, 0.1)';
            markBtn.style.color = '#27ae60';
            markBtn.style.borderColor = '#27ae60';
            markBtn.style.cursor = 'default';
            markBtn.classList.add('marked');
            markBtn.disabled = true;
        }
        if (window.showToast) {
            window.showToast('İşaret kaldırılamadı. Tekrar deneyin.', 'error');
        } else {
            alert('İşaret kaldırılamadı. Lütfen tekrar deneyin.');
        }
    });
}
