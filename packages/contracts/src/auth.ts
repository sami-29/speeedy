/**
 * The `action` the sign-in page's Turnstile widget sets. The Worker refuses a token made for
 * any other action, so a token from another widget cannot ask for a sign-in code.
 */
export const TURNSTILE_ACTION = "sign-in";
