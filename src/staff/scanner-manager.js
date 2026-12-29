import { PUBLIC_MESSAGES } from '../public/i18n/messages.js';
import { createOfficePcControls, listVersionFacts } from './office-pc-controls.js';

const QUEUED_POLL_INTERVAL_MS = 60_000;
const IDLE_POLL_INTERVAL_MS = 300_000;
// Only while a service started from this page has no link yet; that wait is limited, so these are a few extra reads.
const STARTING_POLL_INTERVAL_MS = 20_000;
const VIEW_CHANGE_MIN_INTERVAL_MS = 15_000;
const NON_RETRYABLE_CODES = new Set(['unsupported_content', 'policy_blocked']);
const MIGRATION_LOCKED_STATUSES = new Set(['sent_to_migration', 'migration_approved']);
const TERMINAL_APPLICATION_STATUSES = new Set(['completed', 'cancelled', 'rejected']);

async function requestJson(url, options = {}, fallbackError = 'İşlem tamamlanamadı.') {
    const response = await fetch(url, { credentials: 'same-origin', ...options });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw Object.assign(new Error(payload?.error?.message || fallbackError), {
            status: response.status,
            code: payload?.error?.code
        });
    }
    return payload;
}

async function fetchScanner(path, options = {}) {
    return requestJson(`/api/staff/scanner/${path}`, options, 'Tarama durumu okunamadı.');
}

function createScannerApi() {
    return {
        readStatus: () => fetchScanner('status'),
        retry: (jobId) => fetchScanner('retry', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ job_id: jobId })
        }),
        requestResubmission: (applicationId, code, revisionNumber, reason) => requestJson(
            `/api/staff/applications/${encodeURIComponent(applicationId)}/documents/${encodeURIComponent(code)}/request-resubmission`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ expected_revision_number: revisionNumber, reason })
            }
        ),
        transitionApplication: (applicationId, targetStatus, expectedUpdatedAt) => requestJson(
            `/api/staff/applications/${encodeURIComponent(applicationId)}/status`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ target_status: targetStatus, expected_updated_at: expectedUpdatedAt })
            }
        )
    };
}

function readDocumentLabel(code) {
    if (!code) return '';
    const key = `document${code.replace(/(?:^|_)([a-z0-9])/g, (_, ch) => ch.toUpperCase())}`;
    return PUBLIC_MESSAGES.tr[key] || code;
}

function readFailureReason(job) {
    if (job.scan_status === 'unsafe' || job.result_code === 'malware') {
        return 'Güvenlik taraması dosyayı güvenli bulmadı; yeni dosya yüklenmeli.';
    }
    if (NON_RETRYABLE_CODES.has(job.result_code)) {
        return `Belge bu tarama politikasıyla doğrulanamadı (${job.result_code}). Başvuru sahibi desteklenen dosyayı replacement akışından yüklemeli; aynı dosyayı yeniden taramayın.`;
    }
    return `Tamamlanamayan tarama (${job.result_code}); ${job.attempts} deneme.`;
}

function readDefaultResubmissionReason(job) {
    if (job.scan_status === 'unsafe' || job.result_code === 'malware') {
        return 'Güvenlik taraması dosyayı güvenli bulmadı; lütfen yeni ve temiz bir dosya yükleyin. / Security scan found the file unsafe; please upload a new clean file.';
    }
    return 'Dosya güvenlik taramasından geçemedi; lütfen açılabilir yeni bir PDF veya fotoğraf yükleyin. / File could not pass security scan; please upload a new readable PDF or photo.';
}

function formatScanTime(isoString) {
    if (!isoString) return 'Henüz yok';
    try {
        const date = new Date(isoString);
        if (Number.isNaN(date.getTime())) return isoString;
        return date.toLocaleString('tr-TR', {
            day: 'numeric',
            month: 'long',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
        });
    } catch {
        return isoString;
    }
}

function formatScanDate(isoString) {
    return new Date(isoString).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' });
}

const DAY_MS = 86_400_000;
const CONTACT_LIMIT_MS = 120_000;
const SIGNATURE_WARNING_AGE_MS = 2 * DAY_MS;
// Matches the runner's SCANNER_MAX_SIGNATURE_AGE_SECONDS default and upper bound (7 days).
const SIGNATURE_LIMIT_AGE_MS = 7 * DAY_MS;
// Office PCs warn while stopped. Other or long unseen names (old test and stand-in machines) show only while active.
const OFFICE_PC_ID = /^okul-pc-runner-(\d+)$/;
/** Names people see, by technical id; keep in step with FRIENDLY_NAMES in scripts/office_panel/office_status.py. */
const OFFICE_PC_NAMES = new Map([
    ['okul-pc-runner-1', 'Gri Dell PC'],
    ['okul-pc-runner-2', 'Lenovo ThinkPad']
]);
const OFFICE_PC_KEPT_MS = 30 * DAY_MS;
// The PC's last heartbeat carries this engine version when its scanner is switched off on purpose.
const SWITCHED_OFF = 'switched-off';

const SCAN_LABELS = { starting: 'Başlıyor', scanning: 'Tarıyor', ready: 'Hazır', stopped: 'Durdu', not_ready: 'Hazır değil', switched_off: 'Bilerek kapalı', none: 'Kapalı' };
const READ_LABELS = { connecting: 'Bağlanıyor', ready: 'Bağlı', reading: 'Okuyor', offline: 'Bağlantı kesildi', switched_off: 'Bilerek kapalı', none: 'Kurulu değil', unknown: 'Bilinmiyor' };
const GOOD_STATES = new Set(['scanning', 'ready', 'reading']);
const BAD_STATES = new Set(['stopped', 'not_ready', 'offline']);

function readAge(isoString, now) {
    return isoString ? now - Date.parse(isoString) : NaN;
}

function formatAge(age) {
    if (!Number.isFinite(age)) return 'Bilinmiyor';
    if (age < 60_000) return 'az önce';
    if (age < 3_600_000) return `${Math.floor(age / 60_000)} dk önce`;
    if (age < DAY_MS) return `${Math.floor(age / 3_600_000)} saat önce`;
    return `${Math.floor(age / DAY_MS)} gün önce`;
}

function readScanState(runner, now) {
    if (!runner) return 'none';
    if (runner.engine_version === SWITCHED_OFF) return 'switched_off';
    // A long scan delays the heartbeat, so a running lease also counts as contact.
    if (!runner.scanning && !(readAge(runner.seen_at, now) <= CONTACT_LIMIT_MS)) return 'stopped';
    if (runner.health !== 'ready' || !(readAge(runner.signature_updated_at, now) <= SIGNATURE_LIMIT_AGE_MS)) return 'not_ready';
    return runner.scanning ? 'scanning' : 'ready';
}

/** Merges scanners and readers by name into the PCs worth showing. `isStarting` names services started a moment ago. */
function readOfficePcs(status, now, isStarting) {
    const runners = new Map((status.runners || []).map((runner) => [runner.runner_id, runner]));
    const readers = new Map((status.readers || []).map((reader) => [reader.name, reader]));
    const controls = new Map((status.controls || []).map((control) => [control.name, control]));
    return [...new Set([...runners.keys(), ...readers.keys(), ...controls.keys()])].map((id) => {
        const [runner, reader, control] = [runners.get(id), readers.get(id), controls.get(id)];
        const reported = control?.report?.services;
        const officeNumber = OFFICE_PC_ID.exec(id)?.[1];
        const lastContact = [runner?.seen_at, reader?.last_seen_at, control?.last_seen_at].filter(Boolean)
            .sort((left, right) => Date.parse(right) - Date.parse(left))[0] || null;
        // A scanner that was closed on purpose sends nothing more; a heartbeat after that report means it was opened again.
        const isScanOff = reported?.scanner?.state === 'off' && !(Date.parse(runner?.seen_at) > Date.parse(control.reported_at));
        const seenScan = isScanOff ? 'switched_off' : readScanState(runner, now);
        const isScanUnseen = !isScanOff && ['stopped', 'switched_off', 'none'].includes(seenScan);
        const scan = isScanUnseen && isStarting(id, 'scanner') ? 'starting' : seenScan;
        const link = reader?.state || (status.readers ? 'none' : 'unknown');
        let read = link;
        if (link === 'offline' && reported?.reader?.state === 'off') read = 'switched_off';
        else if (link === 'offline' && isStarting(id, 'reader')) read = 'connecting';
        const isReading = read === 'ready' || read === 'reading';
        const isActive = isReading || control?.connected || runner?.scanning || readAge(runner?.seen_at, now) <= CONTACT_LIMIT_MS;
        const isKept = Boolean(officeNumber) && (isReading || readAge(lastContact, now) <= OFFICE_PC_KEPT_MS);
        return {
            id, scan, read, lastContact, isReading, isActive, isKept, control,
            name: OFFICE_PC_NAMES.get(id) || (officeNumber ? `Ofis Bilgisayarı ${officeNumber}` : id),
            canScan: scan === 'scanning' || scan === 'ready',
            health: runner?.health,
            engineVersion: runner?.engine_version,
            signatureVersion: runner?.signature_version,
            signatureAt: runner?.signature_updated_at,
            signatureAge: readAge(runner?.signature_updated_at, now),
            // A link that dropped a moment ago usually reconnects by itself.
            isReaderLost: read === 'offline' && readAge(reader.last_seen_at, now) > CONTACT_LIMIT_MS
                && readAge(reader.last_seen_at, now) <= OFFICE_PC_KEPT_MS
        };
    }).filter((pc) => pc.isKept || pc.isActive)
        .sort((left, right) => Number(right.isKept) - Number(left.isKept) || String(left.id).localeCompare(right.id, 'tr', { numeric: true }));
}

function describeEngineProblem(pc) {
    if (pc.signatureAge > SIGNATURE_LIMIT_AGE_MS) return 'virüs veritabanı 7 günden eski';
    if (pc.health === 'signature_stale') return 'virüs veritabanı çok eski';
    return pc.health === 'update_failed' ? 'virüs veritabanı güncellenemiyor' : 'tarama motoru hazır değil';
}

/** What to do about a problem: press the button when the PC can be reached from here, otherwise go to it. */
function readAdvice(pc, firstCheck, services) {
    if (pc.control?.connected) {
        // A program that runs without its link offers no Başlat, and Başlat would leave it as it is.
        const isRunning = services.some((name) => pc.control.report?.services[name]?.state === 'running');
        return `Ayrıntılar bölümünde ${isRunning ? 'Kapat\'a, sonra Başlat\'a' : 'Başlat\'a'} basın.`;
    }
    return pc.control ? 'Bilgisayarın açık ve internete bağlı olduğunu kontrol edin.' : `${firstCheck} ofis panelini kontrol edin.`;
}

/** Describes one PC's problems without relative times, so an unchanged problem gives unchanged text. @returns {{label: string, text: string}|null} */
function readPcProblem(pc, pcs) {
    if (!pc.isKept) return null;
    const isStopped = pc.scan === 'stopped';
    const isScanLost = isStopped || pc.scan === 'not_ready';
    const labels = [];
    const sentences = [];
    if (isStopped && pc.isReaderLost) {
        labels.push('bağlantı yok');
        sentences.push(`Belge tarama ve okuma durdu. ${readAdvice(pc, 'Bilgisayarı açın; açıksa', ['scanner', 'reader'])}`);
    } else {
        if (isStopped) {
            labels.push('belge taraması durdu');
            sentences.push(`Belge taraması durdu. ${readAdvice(pc, pc.isReading ? 'Bilgisayar açık;' : 'Bilgisayarı açın; açıksa', ['scanner'])}`);
        } else if (pc.scan === 'not_ready') {
            const problem = describeEngineProblem(pc);
            labels.push(problem);
            sentences.push(`${problem[0].toLocaleUpperCase('tr')}${problem.slice(1)}; bu bilgisayar tarama yapmıyor. ${readAdvice(pc, 'İnterneti ve', ['scanner'])}`);
        } else if (pc.canScan && pc.signatureAge > SIGNATURE_WARNING_AGE_MS) {
            labels.push('Virüs veritabanı 2 günden eski');
            sentences.push(`Virüs veritabanı 2 günden eski; güncelleme gecikiyor, tarama sürüyor. ${readAdvice(pc, 'İnterneti ve', ['scanner'])}`);
        }
        if (pc.isReaderLost) {
            labels.push('belge okuma bağlantısı kesildi');
            sentences.push(`Belge okuma bağlantısı kesildi${pc.canScan ? '; bu bilgisayarda tarama sürüyor' : ''}. ${readAdvice(pc, 'Bilgisayarı ve', ['reader'])}`);
        }
    }
    if (labels.length === 0) return null;
    const others = pcs.filter((other) => other !== pc);
    const continuing = [
        ...(isScanLost ? [['tarama', others.some((other) => other.canScan)]] : []),
        ...(pc.isReaderLost ? [['okuma', others.some((other) => other.isReading)]] : [])
    ];
    const kept = continuing.filter(([, isKept]) => isKept);
    if (kept.length > 0) {
        sentences.push(kept.length === continuing.length ? 'Diğer bilgisayar çalışmaya devam ediyor.'
            : `Diğer bilgisayarda yalnız belge ${kept[0][0]} sürüyor.`);
    }
    return { name: pc.name, label: labels.join(', '), text: sentences.join(' ') };
}

function readHostSummary(status, pcs) {
    if (!status.runners?.length) return 'Tarama hostundan henüz sinyal alınmadı.';
    if (pcs.some((pc) => pc.canScan)) return 'Tarama hostu hazır. Durum bu yenilemenin anını gösterir.';
    return pcs.some((pc) => pc.scan === 'not_ready')
        ? 'Tarama motoru hazır değil veya imzalar bayat; güvenli sonuç üretilemiyor.'
        : 'Tarama hostu çevrimdışı; işler kuyrukta korunuyor.';
}

/** Mounts operator health and audited retries with compact toggleable presentation. @param {HTMLElement} root Mount. @param {object} api Transport adapter. @returns {void} Registers controls. */
export function initializeScannerManager(root, api = createScannerApi()) {
    root.className = 'staff-scanner-panel';
    const document = root.ownerDocument;
    let isDetailsOpen = false;

    const header = document.createElement('div');
    header.className = 'staff-scanner-header';

    const titleGroup = document.createElement('div');
    titleGroup.className = 'staff-scanner-title-group';

    const title = document.createElement('strong');
    title.className = 'staff-scanner-title';
    title.textContent = '🛡️ Belge Güvenlik Taraması';

    const badge = document.createElement('span');
    badge.className = 'staff-scanner-badge badge-neutral';
    badge.textContent = 'Durum sorgulanıyor…';

    titleGroup.append(title, badge);

    const actions = document.createElement('div');
    actions.className = 'staff-scanner-actions';

    const refresh = document.createElement('button');
    refresh.type = 'button';
    refresh.className = 'btn btn-outline btn-sm';
    refresh.dataset.action = 'refresh-scanner';
    refresh.textContent = 'Tarama durumunu yenile';

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'btn btn-outline btn-sm staff-scanner-toggle';
    toggle.dataset.action = 'toggle-scanner-details';
    toggle.setAttribute('aria-expanded', 'false');

    const toggleLabel = document.createElement('span');
    toggleLabel.className = 'staff-scanner-toggle-label';
    toggleLabel.textContent = 'Ayrıntılar';

    const SVG_NS = 'http://www.w3.org/2000/svg';
    const chevron = document.createElementNS(SVG_NS, 'svg');
    chevron.setAttribute('class', 'staff-scanner-toggle-chevron');
    chevron.setAttribute('width', '14');
    chevron.setAttribute('height', '14');
    chevron.setAttribute('viewBox', '0 0 24 24');
    chevron.setAttribute('fill', 'none');
    chevron.setAttribute('stroke', 'currentColor');
    chevron.setAttribute('stroke-width', '2');
    chevron.setAttribute('stroke-linecap', 'round');
    chevron.setAttribute('stroke-linejoin', 'round');
    chevron.setAttribute('aria-hidden', 'true');
    const chevronPath = document.createElementNS(SVG_NS, 'path');
    chevronPath.setAttribute('d', 'm6 9 6 6 6-6');
    chevron.append(chevronPath);
    toggle.append(toggleLabel, chevron);

    actions.append(refresh, toggle);
    header.append(titleGroup, actions);
    root.append(header);

    // Stays in the page and changes only with its text, so a poll without news is not announced again.
    const warnings = document.createElement('div');
    warnings.className = 'staff-scanner-warnings';
    warnings.setAttribute('role', 'status');
    root.append(warnings);

    const detailsCollapse = document.createElement('div');
    detailsCollapse.className = 'staff-scanner-details-collapse';
    detailsCollapse.setAttribute('aria-hidden', 'true');
    detailsCollapse.inert = true;

    const detailsInner = document.createElement('div');
    detailsInner.className = 'staff-scanner-details-inner';

    const detailsRoot = document.createElement('div');
    detailsRoot.className = 'staff-scanner-details';

    const summary = document.createElement('p');
    summary.className = 'staff-scanner-summary-text';
    summary.setAttribute('aria-live', 'polite');
    const detailsBody = document.createElement('div');
    detailsRoot.append(summary, detailsBody);

    detailsInner.append(detailsRoot);
    detailsCollapse.append(detailsInner);
    root.append(detailsCollapse);

    toggle.addEventListener('click', () => {
        isDetailsOpen = !isDetailsOpen;
        detailsCollapse.classList.toggle('is-open', isDetailsOpen);
        detailsCollapse.setAttribute('aria-hidden', String(!isDetailsOpen));
        detailsCollapse.inert = !isDetailsOpen;
        toggle.setAttribute('aria-expanded', String(isDetailsOpen));
        toggleLabel.textContent = isDetailsOpen ? 'Ayrıntıları Gizle' : 'Ayrıntılar';
    });

    function setText(element, text) {
        if (element.textContent !== text) element.textContent = text;
    }

    function renderWarnings(items) {
        if ([...warnings.children].map((item) => item.textContent).join('\n')
            === items.map(({ name, text }) => `${name}: ${text}`).join('\n')) return;
        warnings.replaceChildren(...items.map(({ name, text }) => {
            const item = document.createElement('p');
            item.className = 'staff-scanner-warning';
            const pcName = document.createElement('strong');
            pcName.textContent = `${name}:`;
            item.append(pcName, ` ${text}`);
            return item;
        }));
    }

    const officeControls = createOfficePcControls({ document, send: api.sendCommand, reload: () => loadStatus() });

    function createPcCard(pc, hasProblem, now, { pcs, canControl }) {
        const card = document.createElement('li');
        card.className = 'staff-scanner-pc';
        card.dataset.pc = pc.id;
        card.classList.toggle('is-warning', hasProblem);
        const heading = document.createElement('div');
        heading.className = 'staff-scanner-pc-heading';
        const name = document.createElement('strong');
        name.textContent = pc.name;
        heading.append(name);
        if (pc.name !== pc.id) {
            const id = document.createElement('small');
            id.textContent = pc.id;
            heading.append(id);
        }
        const facts = document.createElement('dl');
        const addFact = (label, value, { state, at } = {}) => {
            const fact = document.createElement('div');
            const term = document.createElement('dt');
            term.textContent = `${label}: `;
            const description = document.createElement('dd');
            description.textContent = value;
            if (GOOD_STATES.has(state)) description.className = 'is-good';
            if (BAD_STATES.has(state)) description.className = 'is-bad';
            if (at) description.title = formatScanTime(at);
            fact.append(term, description);
            facts.append(fact);
        };
        const hasControls = Boolean(pc.control?.report);
        if (hasControls) {
            const others = pcs.filter((other) => other !== pc);
            card.append(heading, officeControls.draw(pc, pc.control, { canControl,
                knownLabels: { scanner: { text: SCAN_LABELS[pc.scan], isGood: GOOD_STATES.has(pc.scan), isStarting: pc.scan === 'starting' },
                    reader: { text: READ_LABELS[pc.read], isGood: GOOD_STATES.has(pc.read), isStarting: pc.read === 'connecting' } },
                isLast: (service) => service === 'scanner' ? !others.some((other) => other.canScan)
                    : service === 'reader' && !others.some((other) => other.isReading) }));
            for (const [label, value] of listVersionFacts(pc.control, formatScanDate)) addFact(label, value);
            if (pc.engineVersion && pc.engineVersion !== SWITCHED_OFF) addFact('Virüs programı', `ClamAV ${pc.engineVersion}`);
        } else {
            addFact('Belge tarama', SCAN_LABELS[pc.scan], { state: pc.scan });
            addFact('Belge okuma', READ_LABELS[pc.read], { state: pc.read });
        }
        addFact('Son bağlantı', formatAge(readAge(pc.lastContact, now)), { at: pc.lastContact });
        if (!['switched_off', 'none'].includes(pc.scan)) {
            const version = hasControls && pc.signatureVersion ? `${pc.signatureVersion} · ` : '';
            addFact('Virüs veritabanı', `${version}${formatAge(pc.signatureAge)}`, { at: pc.signatureAt });
        }
        if (!hasControls) card.append(heading);
        card.append(facts);
        return card;
    }

    function renderStatus(status) {
        const now = Date.now();
        const backlog = (status.jobs || [])
            .filter((item) => ['queued', 'leased'].includes(item.status))
            .reduce((total, item) => total + item.count, 0);
        const pcs = readOfficePcs(status, now, officeControls.isStarting);
        const problems = pcs.map((pc) => readPcProblem(pc, pcs));
        const warningItems = problems.filter(Boolean);
        const hostSummary = readHostSummary(status, pcs);
        const isOffline = Boolean(status.runners?.length) && !pcs.some((pc) => pc.canScan);
        const failedJobs = status.failed_jobs || [];
        // failed_jobs is capped at 50 current records; the full count comes from actionable_failed_total (or job counter fallback).
        const failedTotal = typeof status.actionable_failed_total === 'number'
            ? status.actionable_failed_total
            : ((status.jobs || []).find((item) => item.status === 'failed')?.count ?? failedJobs.length);
        const sampleNotice = failedTotal > failedJobs.length ? ` (ilk ${failedJobs.length} kayıt gösteriliyor)` : '';

        const isScanStarting = pcs.some((pc) => pc.scan === 'starting');

        if (isOffline && isScanStarting) {
            badge.className = 'staff-scanner-badge badge-warning';
            badge.textContent = '⏳ Belge taraması başlıyor';
        } else if (isOffline) {
            badge.className = 'staff-scanner-badge badge-danger';
            badge.textContent = '⚠️ Tarama Servisi Çevrimdışı';
        } else if (warningItems.length > 0) {
            badge.className = 'staff-scanner-badge badge-amber';
            badge.textContent = warningItems.length === 1 ? `⚠️ ${warningItems[0].name}: ${warningItems[0].label}`
                : `⚠️ Sorun var: ${warningItems.map(({ name }) => name).join(', ')}`;
        } else if (backlog > 0) {
            badge.className = 'staff-scanner-badge badge-warning';
            badge.textContent = `⏳ ${backlog} Belge Kuyrukta`;
        } else if (failedTotal > 0) {
            badge.className = 'staff-scanner-badge badge-amber';
            badge.textContent = `⚠️ ${failedTotal} Doğrulanamayan Dosya`;
        } else {
            badge.className = 'staff-scanner-badge badge-success';
            badge.textContent = '🟢 Tarama Servisi Aktif (0 bekleyen)';
        }

        renderWarnings([...warningItems, ...(isOffline ? pcs.filter((pc) => pc.isKept && pc.scan === 'switched_off') : [])
            .map(({ name, control }) => ({ name, text: control?.connected
                ? 'Taraması bilerek kapalı; Ayrıntılar bölümünde Başlat ile açılır.' : 'Yedek tarayıcısı kapalı; açma adımı kurulum rehberinde.' }))]);

        setText(summary, `Kuyrukta veya işlemde: ${backlog}. Doğrulanamayan dosya: ${failedTotal}${sampleNotice}. ${hostSummary} Son başarılı tarama: ${formatScanTime(status.last_successful_scan)}`);
        detailsBody.replaceChildren();
        if (pcs.length > 0) {
            const cards = document.createElement('ul');
            cards.className = 'staff-scanner-pcs';
            cards.setAttribute('aria-label', 'Ofis bilgisayarları');
            cards.append(...pcs.map((pc, index) => createPcCard(pc, Boolean(problems[index]), now,
                { pcs, canControl: status.can_control === true })));
            detailsBody.append(cards);
            officeControls.restoreFocus(cards);
        }

        if (failedJobs.length > 0) {
            const failuresContainer = document.createElement('div');
            failuresContainer.className = 'staff-scanner-failures';
            failedJobs.forEach((job) => {
                const row = document.createElement('div');
                row.className = 'staff-scanner-failure-item';
                const requiresReplacement = NON_RETRYABLE_CODES.has(job.result_code) || job.scan_status === 'unsafe';
                row.classList.add(requiresReplacement ? 'is-warning' : 'is-danger');

                const info = document.createElement('div');
                info.className = 'staff-scanner-failure-info';
                const studentName = [job.first_name, job.last_name].filter(Boolean).join(' ');
                const metaParts = [studentName, job.student_number, readDocumentLabel(job.document_code)].filter(Boolean);
                if (metaParts.length > 0) {
                    const meta = document.createElement('strong');
                    meta.className = 'staff-scanner-failure-meta';
                    meta.textContent = metaParts.join(' · ');
                    info.append(meta);
                }
                const reasonText = document.createElement('span');
                reasonText.className = 'staff-scanner-failure-reason';
                reasonText.textContent = readFailureReason(job);
                info.append(reasonText);

                const rowActions = document.createElement('div');
                rowActions.className = 'staff-scanner-failure-actions';

                if (job.application_id) {
                    const openButton = document.createElement('button');
                    openButton.type = 'button';
                    openButton.className = 'btn btn-outline btn-sm';
                    openButton.dataset.action = 'open-application';
                    openButton.textContent = 'Başvuruyu aç';
                    openButton.addEventListener('click', () => {
                        const view = document.defaultView || window;
                        const EventCtor = view?.CustomEvent || (typeof CustomEvent === 'function' ? CustomEvent : null);
                        if (EventCtor) {
                            document.dispatchEvent(new EventCtor('staff-scanner:open-application', {
                                detail: { applicationId: job.application_id }
                            }));
                        }
                    });
                    rowActions.append(openButton);
                }

                if (MIGRATION_LOCKED_STATUSES.has(job.application_status)) {
                    const note = document.createElement('span');
                    note.className = 'staff-scanner-migration-note';
                    note.textContent = 'Önce Göç\'ten geri alın';
                    rowActions.append(note);
                } else if (!TERMINAL_APPLICATION_STATUSES.has(job.application_status)
                    && (job.revision_status === 'resubmission_required'
                        || job.review_status === 'resubmission_required'
                        || (job.application_status === 'resubmission_required' && job.can_request_resubmission === false))) {
                    const note = document.createElement('span');
                    note.className = 'staff-scanner-migration-note';
                    note.textContent = 'Öğrenciden yeni dosya bekleniyor';
                    rowActions.append(note);
                } else if (!TERMINAL_APPLICATION_STATUSES.has(job.application_status)
                    && job.can_request_resubmission !== false
                    && job.application_id && job.document_code && job.revision_number != null
                    && typeof api.requestResubmission === 'function') {
                    const requestButton = document.createElement('button');
                    requestButton.type = 'button';
                    requestButton.className = 'btn btn-primary btn-sm';
                    requestButton.dataset.action = 'request-resubmission';
                    requestButton.textContent = job.application_status === 'submitted'
                        ? 'İncelemeye al ve tekrar iste'
                        : 'Tekrar yükleme iste';
                    requestButton.addEventListener('click', () => openScannerResubmissionForm(row, job, requestButton));
                    rowActions.append(requestButton);
                }

                if (!requiresReplacement && job.has_scan_job !== false) {
                    const retryButton = document.createElement('button');
                    retryButton.type = 'button';
                    retryButton.className = 'btn btn-outline btn-sm';
                    retryButton.dataset.action = 'retry-scan';
                    retryButton.textContent = 'Taramayı yeniden dene';
                    retryButton.addEventListener('click', () => retryJob(job.id, retryButton));
                    rowActions.append(retryButton);
                }

                row.append(info, rowActions);
                failuresContainer.append(row);
            });
            detailsBody.append(failuresContainer);
        } else {
            const cleanText = document.createElement('p');
            cleanText.className = 'staff-scanner-clean-text';
            cleanText.textContent = 'Tüm taranan belgeler güvenli ve onaylı.';
            detailsBody.append(cleanText);
        }

        const isWaiting = isScanStarting || pcs.some((pc) => pc.read === 'connecting');
        schedulePoll(isWaiting ? STARTING_POLL_INTERVAL_MS : backlog > 0 ? QUEUED_POLL_INTERVAL_MS : IDLE_POLL_INTERVAL_MS);
    }

    let pollTimer = null;
    let nextPollDueAt = null;
    let pollSkippedWhileHidden = false;
    let isPausedWhileHidden = false;
    let pollingSuspendedForAuth = false;
    let inFlightLoad = null;
    let lastLoadCompletedAt = 0;

    function isTabHiddenForScheduling() {
        return isPausedWhileHidden || (document.hidden === true && document.visibilityState === 'hidden');
    }

    function clearPollTimer() {
        if (pollTimer !== null) {
            const view = root.ownerDocument?.defaultView || window;
            (view?.clearTimeout || clearTimeout)(pollTimer);
            pollTimer = null;
        }
    }

    function isAuthError(error) {
        return error?.status === 401 || error?.status === 403;
    }

    function schedulePoll(delayMs) {
        clearPollTimer();
        const view = root.ownerDocument?.defaultView || window;
        if (!view || view.closed) return;
        const safeDelay = Math.max(0, delayMs);
        nextPollDueAt = Date.now() + safeDelay;
        pollSkippedWhileHidden = false;
        if (isTabHiddenForScheduling()) return;
        pollTimer = view.setTimeout(() => {
            pollTimer = null;
            if (document.hidden) {
                pollSkippedWhileHidden = true;
                return;
            }
            nextPollDueAt = null;
            void loadStatus().catch(() => {});
        }, safeDelay);
        if (typeof pollTimer?.unref === 'function') pollTimer.unref();
    }

    function loadStatus() {
        if (inFlightLoad) return inFlightLoad;
        clearPollTimer();
        pollSkippedWhileHidden = false;
        nextPollDueAt = null;
        refresh.disabled = true;
        const request = (async () => {
            try {
                const status = await api.readStatus();
                pollingSuspendedForAuth = false;
                lastLoadCompletedAt = Date.now();
                renderStatus(status);
            } catch (error) {
                badge.className = 'staff-scanner-badge badge-danger';
                badge.textContent = 'Tarama durumu alınamadı';
                renderWarnings([]);
                setText(summary, '');
                const err = document.createElement('p');
                err.textContent = 'Tarama durumu alınamadı. Yenileyin; belgeler güvenli kabul edilmedi.';
                detailsBody.replaceChildren(err);
                if (isAuthError(error)) {
                    pollingSuspendedForAuth = true;
                } else {
                    schedulePoll(IDLE_POLL_INTERVAL_MS);
                }
            } finally {
                inFlightLoad = null;
                refresh.disabled = false;
            }
        })();
        inFlightLoad = request;
        return request;
    }

    function openScannerResubmissionForm(row, job, triggerButton) {
        const existingForm = row.querySelector('.staff-scanner-resubmission-form');
        if (existingForm) {
            existingForm.querySelector('textarea')?.focus();
            return;
        }
        const form = document.createElement('form');
        form.className = 'staff-scanner-resubmission-form';
        const textarea = document.createElement('textarea');
        textarea.name = 'reason';
        textarea.rows = 3;
        textarea.required = true;
        textarea.minLength = 3;
        textarea.maxLength = 1000;
        textarea.dataset.action = 'scanner-resubmission-reason';
        textarea.value = readDefaultResubmissionReason(job);

        const formActions = document.createElement('div');
        formActions.className = 'staff-scanner-resubmission-actions';
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'btn btn-outline btn-sm';
        cancel.dataset.action = 'cancel-scanner-resubmission';
        cancel.textContent = 'Vazgeç';
        const submit = document.createElement('button');
        submit.type = 'submit';
        submit.className = 'btn btn-primary btn-sm';
        submit.dataset.action = 'submit-scanner-resubmission';
        submit.textContent = 'Gönder';
        const errorText = document.createElement('p');
        errorText.className = 'staff-scanner-resubmission-error';
        errorText.setAttribute('role', 'alert');
        errorText.hidden = true;

        cancel.addEventListener('click', () => form.remove());
        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            const reason = textarea.value.trim();
            if ([...reason.replace(/[\s\p{C}]/gu, '')].length < 3) {
                errorText.textContent = 'En az 3 karakter girin.';
                errorText.hidden = false;
                return;
            }
            submit.disabled = true;
            cancel.disabled = true;
            errorText.hidden = true;
            let step1SucceededInSubmit = false;
            try {
                if (job.application_status === 'submitted') {
                    const transitioned = await api.transitionApplication(
                        job.application_id,
                        'under_review',
                        job.application_updated_at
                    );
                    step1SucceededInSubmit = true;
                    job.application_status = transitioned?.application_status || transitioned?.application?.status || 'under_review';
                    const nextUpdatedAt = transitioned?.updated_at || transitioned?.application?.updated_at;
                    if (nextUpdatedAt) {
                        job.application_updated_at = nextUpdatedAt;
                    }
                    triggerButton.textContent = 'Tekrar yükleme iste';
                }
                await api.requestResubmission(
                    job.application_id,
                    job.document_code,
                    job.revision_number,
                    reason
                );
                await loadStatus();
                const view = document.defaultView || window;
                const EventCtor = view?.CustomEvent || (typeof CustomEvent === 'function' ? CustomEvent : null);
                if (EventCtor) {
                    document.dispatchEvent(new EventCtor('staff-scanner:resubmission-requested', {
                        detail: { applicationId: job.application_id, documentCode: job.document_code }
                    }));
                }
            } catch (error) {
                errorText.textContent = error?.message || 'Yeniden yükleme isteği gönderilemedi. Tekrar deneyin.';
                errorText.hidden = false;
                try {
                    const status = await api.readStatus();
                    const freshJob = (status?.failed_jobs || []).find((entry) =>
                        entry.id === job.id
                        || (entry.application_id === job.application_id && entry.document_code === job.document_code)
                    );
                    if (freshJob) {
                        const preservedStatus = step1SucceededInSubmit && freshJob.application_status === 'submitted'
                            ? job.application_status
                            : freshJob.application_status;
                        const preservedUpdatedAt = step1SucceededInSubmit && freshJob.application_status === 'submitted'
                            ? job.application_updated_at
                            : freshJob.application_updated_at;
                        Object.assign(job, freshJob, {
                            application_status: preservedStatus,
                            application_updated_at: preservedUpdatedAt
                        });
                        triggerButton.textContent = job.application_status === 'submitted'
                            ? 'İncelemeye al ve tekrar iste'
                            : 'Tekrar yükleme iste';
                    }
                } catch {
                    // Keep the open form, typed reason, and error even if status refresh fails.
                }
                submit.disabled = false;
                cancel.disabled = false;
            }
        });

        formActions.append(cancel, submit);
        form.append(textarea, formActions, errorText);
        row.append(form);
        textarea.focus();
    }

    async function retryJob(jobId, button) {
        button.disabled = true;
        try {
            await api.retry(jobId);
            await loadStatus();
        } catch {
            detailsBody.append(document.createTextNode('Tarama yeniden başlatılamadı. Güncel durumu yenileyin.'));
        } finally {
            button.disabled = false;
        }
    }

    const handleGlobalRefresh = () => { void loadStatus().catch(() => {}); };
    refresh.addEventListener('click', handleGlobalRefresh);
    root.ownerDocument.addEventListener('scanner:refresh', handleGlobalRefresh);
    root.ownerDocument.addEventListener('staff-applications:view-changed', (event) => {
        if (event.detail?.view === 'detail') return;
        if (pollingSuspendedForAuth || isTabHiddenForScheduling()) return;
        if (lastLoadCompletedAt > 0 && Date.now() - lastLoadCompletedAt < VIEW_CHANGE_MIN_INTERVAL_MS) {
            return;
        }
        handleGlobalRefresh();
    });
    root.ownerDocument.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            isPausedWhileHidden = true;
            clearPollTimer();
            return;
        }
        isPausedWhileHidden = false;
        if (pollingSuspendedForAuth) return;
        if (nextPollDueAt === null && !pollSkippedWhileHidden) return;
        const now = Date.now();
        if (pollSkippedWhileHidden || (nextPollDueAt !== null && now >= nextPollDueAt)) {
            pollSkippedWhileHidden = false;
            nextPollDueAt = null;
            handleGlobalRefresh();
            return;
        }
        if (pollTimer === null && nextPollDueAt !== null) {
            schedulePoll(nextPollDueAt - now);
        }
    });

    void loadStatus().catch(() => {});
}
