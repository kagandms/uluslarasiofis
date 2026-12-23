import {
    buildMissingDocumentMessage,
    buildWhatsAppHref,
    getRequirementDocumentLabels,
    inspectWhatsAppPhone,
    suggestLanguageForNationality
} from '../../shared/missingDocumentMessage.js';
import { computeMissingDocumentReminder } from '../../shared/missingDocumentReminders.js';
import { requireStaff } from '../auth/staffAuth.js';
import { listStandardDocumentPoliciesForType } from '../domain/documentPolicy.js';
import { ApiError } from '../domain/errors.js';
import { extractAuditMissingDetails } from '../domain/migrationSync.js';
import {
    buildCaseDocumentsList,
    buildLocalizedBulletLabels,
    isOnlineRecordEligibleForMissingDocuments,
    isPhysicalRecordEligibleForMissingDocuments,
    isSentWithinRecentWindow,
    parseStoredDocumentsJson,
    validateMissingDocumentRecordId,
    validateMissingDocumentRecordKind,
    validateReceiveMissingDocumentBody,
    validateSendMissingDocumentBody
} from '../domain/missingDocumentsPolicy.js';
import { isValidIsoCalendarDate } from '../domain/yoksisAuditPolicy.js';
import { readJsonBody } from '../http/requestBody.js';
import {
    hasMissingDocumentCasesTable,
    hasMissingDocumentSchema
} from '../repositories/d1/missingDocumentsReader.js';
import { createRepositories, requireMethod, requireSameOrigin } from './shared.js';

const STAFF_ROLES = Object.freeze(['reviewer', 'admin']);
// Fingerprints are given in person, so the code is never among a record's uploads or policies; staff can still ask for it.
const OFFICE_ONLY_DOCUMENT_CODES = Object.freeze(['fingerprint']);

function formatFullName(firstName, lastName) {
    return [firstName, lastName]
        .map((part) => (typeof part === 'string' ? part.trim() : ''))
        .filter(Boolean)
        .join(' ');
}

function buildFallbackLabels(code) {
    const known = getRequirementDocumentLabels(code);
    if (known) return { ...known };
    return { tr: code, en: code, ru: code, tk: code, ar: code };
}

function parseScanGocDocuments(auditRow) {
    if (!auditRow || auditRow.source === 'excel') return [];
    if (auditRow.status_category && auditRow.status_category !== 'missing_documents') return [];
    if (typeof auditRow.documents_json !== 'string' || !auditRow.documents_json.trim()) return [];
    try {
        const parsed = JSON.parse(auditRow.documents_json);
        if (!Array.isArray(parsed)) return [];
        return parsed
            .filter((entry) => entry && typeof entry === 'object' && typeof entry.name === 'string' && entry.name.trim())
            .map((entry) => ({
                name: entry.name.trim(),
                note: typeof entry.note === 'string' ? entry.note.trim() : ''
            }));
    } catch {
        return [];
    }
}

function extractGocContextFields({ overlay, auditRow }) {
    const gocDocuments = parseScanGocDocuments(auditRow);

    let gocNote = null;
    if (overlay?.state === 'missing_documents' && typeof overlay.note === 'string' && overlay.note.trim()) {
        gocNote = overlay.note.trim();
    } else if (auditRow?.source === 'excel' && auditRow.status_category === 'missing_documents') {
        const extracted = extractAuditMissingDetails(auditRow).note;
        gocNote = extracted || null;
    }

    let gocDeadline = null;
    if (overlay?.state === 'missing_documents' && isValidIsoCalendarDate(overlay.deadline)) {
        gocDeadline = overlay.deadline;
    } else if (auditRow?.status_category === 'missing_documents' && isValidIsoCalendarDate(auditRow.missing_deadline)) {
        gocDeadline = auditRow.missing_deadline;
    }

    return { gocDocuments, gocNote, gocDeadline };
}

function formatOpenCaseDto(row, uploadsByCode = null) {
    if (!row) return null;
    const documents = parseStoredDocumentsJson(row.documents_json).map((doc) => {
        if (row.record_kind !== 'online' || doc.source !== 'requirement' || !doc.code) {
            return doc;
        }
        const upload = uploadsByCode?.get(doc.code) ?? null;
        return {
            ...doc,
            uploadedAt: upload?.uploadedAt ?? null,
            ...(upload?.scanStatus ? { scanStatus: upload.scanStatus } : {})
        };
    });
    return {
        id: row.id,
        recordKind: row.record_kind,
        recordId: row.record_id,
        openedAt: row.opened_at,
        openedByStaffName: row.opened_by_staff_name ?? null,
        deadline: row.deadline ?? null,
        documents,
        lastMessageAt: row.last_message_at
    };
}

function formatHistoryMessageDto(row) {
    const storedDocs = parseStoredDocumentsJson(row.documents_json);
    const otherText = typeof row.other_text === 'string' ? row.other_text : '';
    const documents = buildCaseDocumentsList(storedDocs, otherText);
    return {
        id: row.id,
        caseId: row.case_id,
        createdAt: row.created_at,
        staffName: row.staff_name ?? null,
        language: row.language,
        documentCount: documents.length,
        documents,
        otherText,
        deadline: row.deadline ?? null
    };
}

async function loadRecordContext(repositories, recordKind, recordId) {
    if (recordKind === 'online') {
        const record = await repositories.missingDocuments.findOnlineRecord(recordId);
        if (!record) {
            throw new ApiError(404, 'RECORD_NOT_FOUND', 'Başvuru kaydı bulunamadı.');
        }
        return {
            raw: record,
            eligible: isOnlineRecordEligibleForMissingDocuments(record),
            recordDto: {
                kind: 'online',
                id: record.id,
                fullName: formatFullName(record.first_name, record.last_name),
                applicationCode: record.reference_number ?? null,
                nationality: record.nationality ?? null,
                status: record.status
            },
            phone: record.student_phone ?? null,
            studentNumber: record.student_number ?? null
        };
    }

    const intake = await repositories.missingDocuments.findPhysicalRecord(recordId);
    if (!intake) {
        throw new ApiError(404, 'RECORD_NOT_FOUND', 'Fiziksel teslim kaydı bulunamadı.');
    }
    const effectiveStatus = intake.processing_closed_at || intake.legacy_status === 'completed'
        ? 'closed'
        : intake.status;
    return {
        raw: intake,
        eligible: isPhysicalRecordEligibleForMissingDocuments(intake),
        recordDto: {
            kind: 'physical',
            id: intake.id,
            fullName: formatFullName(intake.first_name, intake.last_name),
            applicationCode: intake.tracking_reference ?? null,
            nationality: intake.linked_nationality ?? null,
            status: effectiveStatus
        },
        phone: intake.linked_phone ?? null,
        studentNumber: intake.student_number ?? null
    };
}

/**
 * `GET /api/staff/missing-documents?recordKind=&recordId=`
 * Returns record summary, suggested language, phone validity status, Göç missing-document info,
 * requirement checklist options in 5 languages, open case, history, reminder status, and 24h warning flag.
 */
export async function readStaffMissingDocuments(request, environment) {
    requireMethod(request, 'GET');
    await requireStaff(request, environment, STAFF_ROLES);
    const { searchParams } = new URL(request.url);
    const recordKind = validateMissingDocumentRecordKind(searchParams.get('recordKind'));
    const recordId = validateMissingDocumentRecordId(searchParams.get('recordId'));

    const repositories = createRepositories(environment);
    const recordContext = await loadRecordContext(repositories, recordKind, recordId);

    const [gocContext, openCaseRow, lastReceivedRow, historyRows, requirementCodes] = await Promise.all([
        repositories.missingDocuments.findGocContext({
            recordKind,
            recordId,
            studentNumber: recordContext.studentNumber
        }),
        repositories.missingDocuments.findOpenCase(recordKind, recordId),
        repositories.missingDocuments.findLastReceived(recordKind, recordId),
        repositories.missingDocuments.listHistory(recordKind, recordId),
        recordKind === 'online'
            ? repositories.missingDocuments.listOnlineUploadedRequirementCodes(recordId)
            : Promise.resolve(
                listStandardDocumentPoliciesForType(
                    recordContext.raw.application_route === 'transition'
                        ? 'transition'
                        : recordContext.raw.application_type
                ).map((policy) => policy.code)
            )
    ]);

    const effectivePhone = recordContext.phone || gocContext.auditRow?.phone || null;
    const { gocDocuments, gocNote, gocDeadline } = extractGocContextFields(gocContext);
    const uploadsByCode = recordKind === 'online' && openCaseRow
        ? await repositories.missingDocuments.listOnlineStudentUploadsForCase(recordId, {
            caseId: openCaseRow.id,
            openedAt: openCaseRow.opened_at
        })
        : null;
    const openCase = formatOpenCaseDto(openCaseRow, uploadsByCode);
    const history = historyRows.map(formatHistoryMessageDto);
    const nowMs = Date.now();
    const reminder = computeMissingDocumentReminder({
        isOpen: Boolean(openCase),
        openedAt: openCase?.openedAt ?? null,
        lastMessageAt: openCase?.lastMessageAt ?? null,
        now: nowMs
    });

    return {
        record: recordContext.recordDto,
        suggestedLanguage: suggestLanguageForNationality(recordContext.recordDto.nationality),
        phoneStatus: inspectWhatsAppPhone(effectivePhone),
        gocDocuments,
        gocNote,
        gocDeadline,
        requirementDocuments: [...new Set([...requirementCodes, ...OFFICE_ONLY_DOCUMENT_CODES])].map((code) => ({
            code,
            labels: buildFallbackLabels(code)
        })),
        openCase,
        lastReceived: lastReceivedRow
            ? { receivedAt: lastReceivedRow.closed_at, staffName: lastReceivedRow.staff_name ?? null }
            : null,
        history,
        reminder,
        recentlySent: isSentWithinRecentWindow(history[0]?.createdAt ?? null, nowMs)
    };
}

/**
 * `POST /api/staff/missing-documents/messages`
 * Persists the case/message/conditional Göç overlay/audit atomically and returns the server-built
 * localized WhatsApp message text and `wa.me` link.
 */
export async function sendStaffMissingDocumentMessage(request, environment, requestId) {
    requireMethod(request, 'POST');
    requireSameOrigin(request);
    const staff = await requireStaff(request, environment, STAFF_ROLES);
    const input = validateSendMissingDocumentBody(await readJsonBody(request));
    if (!await hasMissingDocumentSchema(environment.DB)) {
        throw new ApiError(
            503,
            'MISSING_DOCUMENTS_UNAVAILABLE',
            'Eksik evrak takibi şu anda kullanılamıyor. Veritabanı güncellemesi tamamlandığında tekrar deneyin.',
            true
        );
    }
    const repositories = createRepositories(environment);

    const recordContext = await loadRecordContext(repositories, input.recordKind, input.recordId);
    if (!recordContext.eligible) {
        throw new ApiError(
            409,
            'RECORD_NOT_ELIGIBLE',
            'Kapalı, tamamlanmış, iptal edilmiş veya reddedilmiş kayıt için eksik evrak mesajı gönderilemez.'
        );
    }

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const [latestCreatedAt, gocContext] = await Promise.all([
        repositories.missingDocuments.findLatestMessageCreatedAt(input.recordKind, input.recordId),
        recordContext.phone
            ? Promise.resolve({ overlay: null, auditRow: null })
            : repositories.missingDocuments.findGocContext({
                recordKind: input.recordKind,
                recordId: input.recordId,
                studentNumber: recordContext.studentNumber
            })
    ]);

    const recentlySent = isSentWithinRecentWindow(latestCreatedAt, nowMs);
    const caseDocuments = buildCaseDocumentsList(input.documents, input.otherText);
    const bulletLabels = buildLocalizedBulletLabels(caseDocuments, input.language);

    const text = buildMissingDocumentMessage({
        language: input.language,
        fullName: recordContext.recordDto.fullName,
        documents: bulletLabels,
        deadline: input.deadline,
        applicationCode: recordContext.recordDto.applicationCode
    });

    const effectivePhone = recordContext.phone || gocContext.auditRow?.phone || null;
    const whatsapp = buildWhatsAppHref(effectivePhone, text);

    const persisted = await repositories.missingDocuments.recordMessageAndOpenCase({
        caseId: crypto.randomUUID(),
        messageId: crypto.randomUUID(),
        recordKind: input.recordKind,
        recordId: input.recordId,
        staffId: staff.id,
        language: input.language,
        caseDocumentsJson: JSON.stringify(caseDocuments),
        messageDocumentsJson: JSON.stringify(input.documents),
        otherText: input.otherText,
        deadline: input.deadline,
        now,
        requestId,
        auditId: crypto.randomUUID(),
        documentCount: caseDocuments.length
    });

    if (!persisted) {
        throw new ApiError(
            409,
            'RECORD_NOT_ELIGIBLE',
            'Kayıt durumu değiştiği için eksik evrak mesajı kaydedilemedi. Sayfayı yenileyip kontrol edin.'
        );
    }

    const uploadsByCode = input.recordKind === 'online' && persisted.openCase
        ? await repositories.missingDocuments.listOnlineStudentUploadsForCase(input.recordId, {
            caseId: persisted.openCase.id,
            openedAt: persisted.openCase.opened_at
        })
        : null;

    return {
        text,
        whatsapp,
        case: formatOpenCaseDto(persisted.openCase, uploadsByCode),
        message: formatHistoryMessageDto(persisted.message),
        recentlySent
    };
}

/**
 * `POST /api/staff/missing-documents/receive`
 * Marks an open missing-document case as received (`close_reason = 'received'`), unblocking Göç transfer.
 */
export async function receiveStaffMissingDocuments(request, environment, requestId) {
    requireMethod(request, 'POST');
    requireSameOrigin(request);
    const staff = await requireStaff(request, environment, STAFF_ROLES);
    const input = validateReceiveMissingDocumentBody(await readJsonBody(request));
    if (!await hasMissingDocumentCasesTable(environment.DB)) {
        throw new ApiError(
            503,
            'MISSING_DOCUMENTS_UNAVAILABLE',
            'Eksik evrak takibi şu anda kullanılamıyor. Veritabanı güncellemesi tamamlandığında tekrar deneyin.',
            true
        );
    }
    const repositories = createRepositories(environment);

    // Confirm the record still exists and is not deleted.
    await loadRecordContext(repositories, input.recordKind, input.recordId);

    return repositories.missingDocuments.markReceived({
        recordKind: input.recordKind,
        recordId: input.recordId,
        staffId: staff.id,
        now: new Date().toISOString(),
        requestId,
        auditId: crypto.randomUUID()
    });
}

/**
 * Routes `/api/staff/missing-documents`, `/api/staff/missing-documents/messages`,
 * and `/api/staff/missing-documents/receive`.
 */
export async function handleStaffMissingDocuments(request, environment, requestId) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/staff/missing-documents') {
        return readStaffMissingDocuments(request, environment);
    }
    if (pathname === '/api/staff/missing-documents/messages') {
        return sendStaffMissingDocumentMessage(request, environment, requestId);
    }
    if (pathname === '/api/staff/missing-documents/receive') {
        return receiveStaffMissingDocuments(request, environment, requestId);
    }
    throw new ApiError(404, 'NOT_FOUND', 'İstenen kaynak bulunamadı.');
}
