/**
 * True for a path on this server: it starts with exactly one slash, so it can
 * never name another host (`//host`, `/\host`), and it holds no control
 * characters. Used wherever stored or submitted text becomes a link or a
 * redirect: a sign-in's return page, a notification's target.
 */
export function isLocalPath(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 2000 && /^\/(?![/\\])/.test(value) && !/[\u0000-\u001f\u007f]/.test(value);
}
