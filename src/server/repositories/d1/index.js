import { createApplicationRepository } from './applicationRepository.js';
import { createApplicationGocnetRepository } from './applicationGocnetRepository.js';
import { createApplicationSpreadsheetRepository } from './applicationSpreadsheetRepository.js';
import { createApplicationNoteRepository } from './applicationNoteRepository.js';
import { createApplicationRatingRepository } from './applicationRatingRepository.js';
import { createApplicationReviewRepository } from './applicationReviewRepository.js';
import { createAuditRepository } from './auditRepository.js';
import { createDocumentRepository } from './documentRepository.js';
import { createMigrationSyncRepository } from './migrationSyncRepository.js';
import { createMissingDocumentRepository } from './missingDocumentRepository.js';
import { createResubmissionUploadRepository } from './resubmissionUploadRepository.js';
import { createNotificationRepository } from './notificationRepository.js';
import { createInquiryPersonLookupRepository } from './inquiryPersonLookupRepository.js';
import { createOfficeInquiryRepository } from './officeInquiryRepository.js';
import { createRateLimitRepository } from './rateLimitRepository.js';
import { createResidenceFormPrefillLogRepository } from './residenceFormPrefillLogRepository.js';
import { createSessionRepository } from './sessionRepository.js';
import { createStaffRecordNoteRepository } from './staffRecordNoteRepository.js';
import { createStaffRepository } from './staffRepository.js';
import { createStudentRepository } from './studentRepository.js';

/**
 * Creates all D1-backed persistence adapters behind domain-specific interfaces.
 * @param {D1Database} database Cloudflare D1 binding.
 * @returns {object} Repository collection used by application services and Worker routes.
 */
export function createD1Repositories(database) {
    if (!database) throw new TypeError('A D1 database binding is required.');
    const applicationNotes = createApplicationNoteRepository(database);
    return Object.freeze({
        applications: createApplicationRepository(database),
        applicationGocnet: createApplicationGocnetRepository(database),
        applicationSpreadsheet: createApplicationSpreadsheetRepository(database),
        applicationNotes,
        applicationReviews: createApplicationReviewRepository(database, applicationNotes),
        applicationRatings: createApplicationRatingRepository(database),
        audit: createAuditRepository(database),
        documents: createDocumentRepository(database),
        migrationSync: createMigrationSyncRepository(database),
        missingDocuments: createMissingDocumentRepository(database),
        resubmissionUploads: createResubmissionUploadRepository(database),
        notifications: createNotificationRepository(database),
        officeInquiries: createOfficeInquiryRepository(database),
        inquiryPersonLookup: createInquiryPersonLookupRepository(database),
        prefillLogs: createResidenceFormPrefillLogRepository(database),
        rateLimits: createRateLimitRepository(database),
        sessions: createSessionRepository(database),
        staff: createStaffRepository(database),
        staffRecordNotes: createStaffRecordNoteRepository(database),
        students: createStudentRepository(database)
    });
}
