import { DAILY_TOTAL_MAIL_QUOTA, readMailQuotaStatus } from './referenceMailService.js';

/**
 * Mail numbers that only the portal knows, for the usage card: what waits in the queue and what left through Gmail.
 * @param {D1Database} database Cloudflare D1 binding.
 * @returns {Promise<{ waiting: number, gmail_sent: number, gmail_limit: number }|null>} Counts of the last 24 hours for
 *   Gmail; null when they cannot be read.
 */
export async function readMailQueueStatus(database) {
    try {
        const [queue, gmail] = await Promise.all([
            database.prepare(`
                SELECT COUNT(*) AS count FROM notification_outbox
                JOIN notifications ON notifications.id = notification_outbox.notification_id
                WHERE notifications.channel = 'email' AND notifications.is_manual = 0
                  AND notification_outbox.status IN ('pending', 'processing', 'retry')
            `).first(),
            readMailQuotaStatus(database)
        ]);
        return { waiting: Number(queue?.count || 0), gmail_sent: gmail.totalSentCount, gmail_limit: DAILY_TOTAL_MAIL_QUOTA };
    } catch (error) {
        console.error('Mail queue status failed.', { errorName: error?.name || 'UnknownError' });
        return null;
    }
}
