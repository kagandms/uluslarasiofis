import { ApiError } from '../domain/errors.js';
import { requireStaff } from '../auth/staffAuth.js';
import { hashScannerValue, MAX_SCAN_BYTES, requireScannerIdentifier, validateScannerResult } from '../domain/scanner-policy.js';
import { createScannerRepository } from '../repositories/d1/scanner-repository.js';
import { readJsonBody } from '../http/requestBody.js';
import { readOfficeControls } from '../services/officeControl.js';
import { readOfficeReaders } from '../services/officeOcrReader.js';
import { MAX_OCR_BODY_BYTES, summarizeOfficeOcr, validateOfficeOcr } from '../domain/office-ocr.js';
import { requireMethod, requireSameOrigin } from './shared.js';

// Matches the runner's SCANNER_MAX_SIGNATURE_AGE_SECONDS default and upper bound (7 days; ClamAV publishing has stalled for days).
const MAX_SIGNATURE_AGE_MS = 604_800_000;

/** @returns {ApiError} A safe lease conflict. */
function createLeaseConflict() {
    return new ApiError(409, 'SCAN_LEASE_INVALID', 'Tarama işi veya sahiplenme süresi değişti.');
}

// The second office PC has its own secret, so either PC can be shut out alone. Without that secret SCANNER_SECRET speaks for every name.
const SECOND_RUNNER = 'okul-pc-runner-2';
const isUsableSecret = (secret) => typeof secret === 'string' && /^[A-Za-z0-9_-]{43,128}$/.test(secret);

/** @returns {ApiError} A wrong secret, or a right one used under the other PC's name. */
function createUnauthorized() {
    return new ApiError(401,'UNAUTHORIZED','Tarama yetkisi gerekli.');
}

/** Compares two SHA-256 hex digests in constant time. */
function isSameHash(expectedHash, providedHash) {
    let difference = 0;
    for (let index=0;index<expectedHash.length;index+=1) difference |= expectedHash.charCodeAt(index)^providedHash.charCodeAt(index);
    return difference === 0;
}

/**
 * @param {Request} request Machine request. @param {object} environment Bindings.
 * @returns {Promise<(runnerId: string) => void>} Throws unless the caller may act under this runner name.
 * @throws {ApiError} Invalid authentication.
 */
async function requireScanner(request, environment) {
    const { SCANNER_SECRET: first, SCANNER_SECRET_2: second } = environment;
    // A second secret equal to the first would not tell the PCs apart, so it is refused. Even then the second name stays reserved.
    const isSecondNameReserved = Boolean(second);
    const accepted = [
        { secret: first, mayUse: (runnerId) => !isSecondNameReserved || runnerId !== SECOND_RUNNER },
        { secret: second === first ? undefined : second, mayUse: (runnerId) => runnerId === SECOND_RUNNER }
    ].filter(({ secret }) => isUsableSecret(secret));
    if (accepted.length === 0) throw new ApiError(503,'SCANNER_UNAVAILABLE','Tarama hizmeti yapılandırılmamış.');
    if (new URL(request.url).protocol !== 'https:') throw new ApiError(403,'HTTPS_REQUIRED','Güvenli bağlantı gerekli.');
    const providedSecret = request.headers.get('Authorization')?.replace(/^Bearer /,'') || '';
    const [providedHash,...expectedHashes] = await Promise.all([providedSecret.slice(0,256),...accepted.map(({ secret }) => secret)].map(hashScannerValue));
    // Every secret is compared, so the time does not show which one matched.
    const matches = expectedHashes.map((expectedHash) => isSameHash(expectedHash,providedHash));
    const caller = accepted[matches.indexOf(true)];
    if (!caller || providedSecret.length>256) throw createUnauthorized();
    if (!environment.DB || !environment.DOCUMENTS) throw new ApiError(503,'SCANNER_UNAVAILABLE','Tarama hizmeti kullanılamıyor.');
    return (runnerId) => { if (!caller.mayUse(runnerId)) throw createUnauthorized(); };
}

/** @param {object} input Authenticated context. @returns {Promise<object>} One leased job or null. */
async function claim({ request, repository, now, environment, requireRunner }) {
    requireMethod(request,'POST');
    const body = await readJsonBody(request,4096);
    const allowedKeys = new Set(['runner_id', 'application_ids']);
    if (Object.keys(body).length < 1 || Object.keys(body).some((key) => !allowedKeys.has(key))) {
        throw new ApiError(400,'INVALID_SCANNER_INPUT','Tarama isteği doğrulanamadı.');
    }
    const runnerId = requireScannerIdentifier(body.runner_id);
    requireRunner(runnerId);
    const applicationIds = readApplicationScope(body.application_ids);
    if (environment.APP_ENV === 'local') await repository.reconcile(now);
    const token = [...crypto.getRandomValues(new Uint8Array(32))].map((byte)=>byte.toString(16).padStart(2,'0')).join('');
    const job = await repository.claim({ now,runnerId,tokenHash:await hashScannerValue(token),applicationIds });
    if (!job) return { job:null };
    return { job:{ id:job.id,file_id:job.file_id,revision_id:job.revision_id,storage_key:job.storage_key,
        byte_size:job.byte_size,media_type:job.media_type,lease_until:job.lease_until,lease_token:token } };
}

function readApplicationScope(value) {
    if (value === undefined) return null;
    const isApplicationId = (entry) => typeof entry === 'string'
        && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(entry);
    if (!Array.isArray(value) || value.length < 1 || value.length > 50
        || value.some((entry) => !isApplicationId(entry)) || new Set(value).size !== value.length) {
        throw new ApiError(400,'INVALID_SCANNER_INPUT','Tarama isteği doğrulanamadı.');
    }
    return value;
}

/** @param {object} input Job, request and repository context. @returns {Promise<object>} Current job and token digest. @throws {ApiError} Stale authority. */
async function readLease({ request, repository, jobId, now, requireRunner }) {
    const tokenHash = await hashScannerValue(request.headers.get('X-Scan-Lease') || '');
    const job = await repository.findLease({ jobId,tokenHash,now });
    if (!job) throw createLeaseConflict();
    requireRunner(job.runner_id);
    return { job,tokenHash };
}

/** @param {object|null} object Private object metadata. @param {object} job Expected identity. @returns {boolean} Exact metadata match. */
function isExpectedObject(object, job) {
    return object && object.size === job.byte_size && typeof object.etag === 'string'
        && object.etag.length <= 128 && object.httpMetadata?.contentType === job.media_type;
}

/** @param {object} input Authenticated job context. @returns {Promise<Response>} One bounded object. @throws {ApiError} Invalid identity or authority. */
async function readContent({ request, environment, repository, jobId, now, requireRunner }) {
    requireMethod(request,'GET');
    const { job,tokenHash } = await readLease({ request,repository,jobId,now,requireRunner });
    if (Date.parse(now)>Date.parse(job.updated_at)+120_000 || job.byte_size>MAX_SCAN_BYTES) throw createLeaseConflict();
    const object = await environment.DOCUMENTS.head(job.storage_key);
    if (!isExpectedObject(object,job)) throw createLeaseConflict();
    const content = await environment.DOCUMENTS.get(job.storage_key,{ onlyIf:{ etagMatches:object.etag } });
    if (!isExpectedObject(content,job) || content.etag!==object.etag || typeof content.arrayBuffer!=='function') throw createLeaseConflict();
    const bytes = new Uint8Array(await content.arrayBuffer());
    if (bytes.length!==job.byte_size) throw createLeaseConflict();
    const sha256 = await hashScannerValue(bytes);
    if (!await repository.bindContent({ job,tokenHash,now:new Date().toISOString(),etag:object.etag,sha256 })) throw createLeaseConflict();
    return new Response(bytes,{ headers:{ 'Content-Type':'application/octet-stream','Content-Length':String(bytes.length),
        'X-Content-SHA256':sha256,'X-Object-ETag':object.etag,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff' } });
}

/** @param {object} input Authenticated result context. @returns {Promise<object>} Durable acknowledgement. @throws {ApiError} Invalid evidence or expired lease. */
async function recordResult({ request, environment, repository, jobId, now, requireRunner }) {
    requireMethod(request,'POST');
    const { job,tokenHash } = await readLease({ request,repository,jobId,now,requireRunner });
    const result = validateScannerResult({ result:await readJsonBody(request,4096),job,now });
    if (result.outcome!=='failed') {
        const object = await environment.DOCUMENTS.head(job.storage_key);
        if (!isExpectedObject(object,job) || object.etag!==job.object_etag) throw createLeaseConflict();
    }
    if (!await repository.persistResult({ job,result,tokenHash,now:new Date().toISOString() })) throw createLeaseConflict();
    return { recorded:true };
}

/**
 * Turns the office PC's OCR text of one clean, current document into a kind and flag codes. The text itself is never stored.
 * Off unless OFFICE_OCR_MODE is 'observe'; nothing reads the stored facts yet.
 */
async function recordOcr({ request, environment, repository, jobId, now, requireRunner }) {
    if (environment.OFFICE_OCR_MODE!=='observe') throw new ApiError(404,'NOT_FOUND','İstenen kaynak bulunamadı.');
    requireMethod(request,'POST');
    const reading = validateOfficeOcr(await readJsonBody(request,MAX_OCR_BODY_BYTES));
    requireRunner(reading.runner_id);
    const document = await repository.findCleanDocument({ jobId,runnerId:reading.runner_id,sha256:reading.sha256 });
    if (!document) throw createLeaseConflict();
    await repository.saveOcrFacts({ fileId:document.file_id,engine:reading.engine,now,...summarizeOfficeOcr(reading,document) });
    return { recorded:true };
}

/** @param {object} input Authenticated context. @returns {Promise<object>} Safe acknowledgement. */
async function heartbeat({ request, repository, now, requireRunner }) {
    requireMethod(request,'POST');
    const body = await readJsonBody(request,1024);
    if (Object.keys(body).sort().join(',')!=='engine_version,health,runner_id,signature_updated_at,signature_version') throw new ApiError(400,'INVALID_SCANNER_INPUT','Tarama isteği doğrulanamadı.');
    requireRunner(requireScannerIdentifier(body.runner_id));
    if (!['ready','engine_unavailable','signature_stale','update_failed'].includes(body.health)) throw new ApiError(400,'INVALID_SCANNER_INPUT','Tarama isteği doğrulanamadı.');
    for (const value of [body.engine_version,body.signature_version]) {
        if (value!==null && !(typeof value==='string' && /^[\w.+-]{1,64}$/.test(value))) throw new ApiError(400,'INVALID_SCANNER_INPUT','Tarama isteği doğrulanamadı.');
    }
    const signatureTime = typeof body.signature_updated_at === 'string' && body.signature_updated_at.length <= 32
        && /^\d{4}-\d{2}-\d{2}T.*Z$/.test(body.signature_updated_at) ? Date.parse(body.signature_updated_at) : NaN;
    if (body.signature_updated_at!==null && !Number.isFinite(signatureTime)) throw new ApiError(400,'INVALID_SCANNER_INPUT','Tarama isteği doğrulanamadı.');
    if (body.health==='ready' && (!body.engine_version || !body.signature_version
        || !Number.isFinite(signatureTime) || signatureTime>Date.parse(now)+30_000 || signatureTime<Date.parse(now)-MAX_SIGNATURE_AGE_MS)) {
        throw new ApiError(400,'INVALID_SCANNER_INPUT','Tarama isteği doğrulanamadı.');
    }
    await repository.heartbeat({ ...body,now });
    return { recorded:true };
}

/** Routes machine-only scanner calls. @param {Request} request HTTPS request. @param {object} environment Bindings. @returns {Promise<object|Response>} Safe result. @throws {ApiError} Invalid authority or evidence. */
export async function handleScannerRequest(request,environment) {
    const requireRunner = await requireScanner(request,environment);
    const repository = createScannerRepository(environment.DB);
    const now = new Date().toISOString();
    const context = { request,environment,repository,now,requireRunner };
    const pathname = new URL(request.url).pathname;
    if (pathname==='/api/scanner/claim') return claim(context);
    if (pathname==='/api/scanner/heartbeat') return heartbeat(context);
    if (pathname==='/api/scanner/status') {
        requireMethod(request,'GET');
        return repository.readStatus({ includeApplicantDetails: false });
    }
    const match = pathname.match(/^\/api\/scanner\/jobs\/([a-zA-Z0-9_-]{1,64})\/(content|result|ocr)$/);
    if (!match) throw new ApiError(404,'NOT_FOUND','İstenen kaynak bulunamadı.');
    if (match[2]==='content') return readContent({ ...context,jobId:match[1] });
    if (match[2]==='ocr') return recordOcr({ ...context,jobId:match[1] });
    return recordResult({ ...context,jobId:match[1] });
}

/** Reads scanner health or performs an audited retry. @param {Request} request Staff request. @param {object} environment Bindings. @param {string} requestId Correlation. @returns {Promise<object>} Safe status. @throws {ApiError} Invalid staff authority. */
export async function handleStaffScannerRequest(request,environment,requestId) {
    const pathname = new URL(request.url).pathname;
    requireMethod(request,pathname==='/api/staff/scanner/status'?'GET':'POST');
    if (request.method==='POST') requireSameOrigin(request);
    const staff = await requireStaff(request,environment,['reviewer','admin']);
    const repository = createScannerRepository(environment.DB);
    const now = new Date().toISOString();
    if (request.method==='GET') {
        const [status,readers,controls] = await Promise.all([repository.readStatus({ now }),readOfficeReaders(environment),readOfficeControls(environment)]);
        return { ...status,readers,controls,can_control:staff.role==='admin' };
    }
    await repository.reconcile(now);
    const body = await readJsonBody(request,1024);
    if (Object.keys(body).length!==1) throw new ApiError(400,'INVALID_SCANNER_INPUT','Tarama isteği doğrulanamadı.');
    const jobId = requireScannerIdentifier(body.job_id);
    if (!await repository.retry({ jobId,now,staffId:staff.id,requestId })) throw createLeaseConflict();
    return { requeued:true };
}

/** Expedites the current pending document through the existing PC ClamAV queue. */
export async function prioritizeStaffDocumentScan(request, environment, applicationId, documentCode, requestId) {
    requireMethod(request, 'POST');
    requireSameOrigin(request);
    const body = await readJsonBody(request, 1024);
    if (Object.keys(body).length !== 0) throw new ApiError(400, 'INVALID_SCANNER_INPUT', 'Tarama isteği doğrulanamadı.');
    const staff = await requireStaff(request, environment, ['reviewer', 'admin']);
    const repository = createScannerRepository(environment.DB);
    const now = new Date().toISOString();
    await repository.reconcile(now);
    if (!await repository.prioritizePendingDocument({ applicationId, code: documentCode, now, staffId: staff.id, requestId })) {
        throw createLeaseConflict();
    }
    return { queued: true };
}
