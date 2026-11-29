/**
 * The one comparison key for an answer's employee: trimmed and lower-cased, the
 * same normalisation `answerAssigneeFolderName` applies to the v2 folder name.
 * Usernames reach the answers layer from sessions, distribution entries and
 * folder names, and those can differ in case; compare through this, never `===`.
 */
export function answerUserKey(username: string): string {
  return username.trim().toLowerCase();
}

export function sameAnswerUser(left: string, right: string): boolean {
  return answerUserKey(left) === answerUserKey(right);
}
