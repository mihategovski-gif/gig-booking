// Length limits of a review, shared by the server (lib/reviews.ts) and the
// review form in the browser. Kept apart from lib/reviews.ts because that
// module is server-only (it sends email), and a browser import of it breaks
// the page's build.

/** Most characters in a review's text. */
export const REVIEW_BODY_MAX = 1000;
/** Most characters in the name shown with a review. */
export const DISPLAY_NAME_MAX = 60;
