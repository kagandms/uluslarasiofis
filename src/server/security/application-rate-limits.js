/** Campus pilot assumes up to 120 students creating drafts through one NAT in 15 minutes. */
export const APPLICATION_CREATE_RATE_LIMIT = Object.freeze({
    endpoint: 'application-create', maxRequests: 120, windowSeconds: 900
});

/** Every new application passes this once, so it needs the same campus allowance: 120 students behind one NAT. */
export const CONTACT_ACKNOWLEDGEMENT_RATE_LIMIT = Object.freeze({
    endpoint: 'contact-acknowledgement', maxRequests: 120, windowSeconds: 900
});

/** Public status remains manual: 120 students can perform two lookups each, with 60 slots of margin. */
export const APPLICATION_TRACKING_RATE_LIMIT = Object.freeze({
    endpoint: 'application-tracking-lookup', maxRequests: 300, windowSeconds: 900
});

/** Campus NAT shares one IP; allow up to 30 home inquiry submissions per IP in 15 minutes. */
export const INQUIRY_CREATE_RATE_LIMIT = Object.freeze({
    endpoint: 'office-inquiry-create', maxRequests: 30, windowSeconds: 900
});

/** Bounds repeated submissions from the same normalized phone number to 3 per day. */
export const INQUIRY_PER_PHONE_LIMIT = Object.freeze({
    endpoint: 'office-inquiry-phone', maxRequests: 3, windowSeconds: 86400
});

/** Global daily cap across all inquiry submissions to bound D1 writes. */
export const INQUIRY_GLOBAL_DAILY_LIMIT = Object.freeze({
    endpoint: 'office-inquiry-global-daily', identity: 'global', maxRequests: 300, windowSeconds: 86400
});

/** Campus NAT shares one IP; allow up to 60 public chat requests per IP in 15 minutes. */
export const CHATBOT_RATE_LIMIT = Object.freeze({
    endpoint: 'chatbot', maxRequests: 60, windowSeconds: 900
});

/** Bounds one IP's model calls per day to protect the shared Workers AI allowance. */
export const CHATBOT_IP_DAILY_LIMIT = Object.freeze({
    endpoint: 'chatbot-ip-daily', maxRequests: 100, windowSeconds: 86400
});

/** Global daily cap across all public chat model calls sized for campus NAT usage (~0.2 USD/day worst case). */
export const CHATBOT_GLOBAL_DAILY_LIMIT = Object.freeze({
    endpoint: 'chatbot-global-daily', identity: 'global', maxRequests: 300, windowSeconds: 86400
});

/** Bounds one staff member's assistant requests per 15 minutes. */
export const STAFF_ASSISTANT_RATE_LIMIT = Object.freeze({
    endpoint: 'staff-assistant', maxRequests: 40, windowSeconds: 900
});

/** Bounds one staff member's assistant requests per day. */
export const STAFF_ASSISTANT_DAILY_LIMIT = Object.freeze({
    endpoint: 'staff-assistant-daily', maxRequests: 300, windowSeconds: 86400
});

/** Blocks PIN guesses for timesheet people and past corrections after 5 wrong attempts per staff account. */
export const ROSTER_PIN_RATE_LIMIT = Object.freeze({
    endpoint: 'staff-roster-pin', maxRequests: 5, windowSeconds: 900
});

/** Campus NAT shares one IP; allow up to 60 public chat feedback votes per IP in 15 minutes. */
export const CHAT_FEEDBACK_RATE_LIMIT = Object.freeze({
    endpoint: 'chat-feedback', maxRequests: 60, windowSeconds: 900
});

/** Campus allowance like a new application: 120 students behind one NAT may start form reading in 15 minutes. */
export const RESIDENCE_FORM_READ_ADDRESS_LIMIT = Object.freeze({
    endpoint: 'residence-form-read-address', maxRequests: 120, windowSeconds: 900
});

/** One student needs one or two forms; 10 leaves room for a family or a small agency on one computer. */
export const RESIDENCE_FORM_READ_BROWSER_LIMIT = Object.freeze({
    endpoint: 'residence-form-read-browser', maxRequests: 10, windowSeconds: 3600
});

/** Two pages for each of the 120 forms above; also bounds one address that uses permissions obtained from others. */
export const RESIDENCE_FORM_READ_PAGE_LIMIT = Object.freeze({
    endpoint: 'residence-form-read-page', maxRequests: 240, windowSeconds: 900
});

/**
 * All pages of all students. Two PCs at 9 seconds a page read about 800 an hour, so real students meet the queue limit
 * first. An hour, not a day: misuse can then close the feature for an hour at most, and typing always works.
 */
export const RESIDENCE_FORM_READ_GLOBAL_LIMIT = Object.freeze({
    endpoint: 'residence-form-read-global', identity: 'global', maxRequests: 800, windowSeconds: 3600
});
