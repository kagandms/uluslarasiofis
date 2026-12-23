import { formatApplicationTimestamp } from '../shared/application-timestamps.js';

const UPDATE_REASON_LABELS = Object.freeze({
    submitted: 'Başvuru gönderildi',
    review_started: 'İnceleme başlatıldı',
    returned_to_review: 'Yeniden incelemeye alındı',
    sent_to_migration: 'Göç İdaresine gönderildi',
    migration_approved: 'Göç İdaresi onayladı',
    migration_missing_documents: 'Göç İdaresi eksik evrak istedi',
    migration_synced: 'Göç İdaresi kaydıyla eşitlendi',
    completed: 'Başvuru tamamlandı',
    rejected: 'Başvuru reddedildi',
    status_changed: 'Durum değiştirildi',
    document_uploaded: 'Öğrenci belge yükledi',
    document_in_review: 'Yüklenen belge incelemeye alındı',
    document_requested: 'Belge yeniden istendi',
    document_approved: 'Belge onaylandı',
    document_unapproved: 'Belge onayı geri alındı',
    details_corrected: 'Bilgiler düzeltildi',
    access_code_renewed: 'Erişim kodu yenilendi'
});

/**
 * Formats the last update with its reason in parentheses. Updates without a recorded reason show only the date.
 * @param {{updated_at?: string|null, update_reason?: string|null}} application Application row or detail.
 * @returns {string} Turkish date and reason, or a placeholder without a date.
 */
export function formatUpdateWithReason(application) {
    const date = formatApplicationTimestamp(application?.updated_at);
    if (!date) return '—';
    const label = Object.hasOwn(UPDATE_REASON_LABELS, application.update_reason ?? '')
        ? UPDATE_REASON_LABELS[application.update_reason] : '';
    return label ? `${date} (${label})` : date;
}
