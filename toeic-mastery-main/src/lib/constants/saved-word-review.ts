/**
 * Accounts that get the "Từ đã lưu" spaced-repetition mode on
 * /vocabulary/review (and its mode switch). Everyone else keeps the plain
 * web-words review. Add an email here to open it to another account.
 */
const SAVED_WORD_REVIEW_EMAILS = new Set(["bichoa05@gmail.com"]);

export function canUseSavedWordReview(email: string | null | undefined) {
  return !!email && SAVED_WORD_REVIEW_EMAILS.has(email.trim().toLowerCase());
}
