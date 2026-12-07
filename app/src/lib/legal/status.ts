/**
 * Whether the Privacy Policy and the Terms still wait for the lawyer's review. The pages show
 * their "awaiting lawyer review" note while this is true. The go-live gate ("the lawyer has
 * reviewed the Terms and Privacy") is the one change that turns it off.
 */
export const LAWYER_REVIEW_PENDING = true;

/**
 * Whether Plus is on sale. While false, `/privacy` and `/terms` show their launch edition: the
 * free app only, with Plus marked as coming (`edition.ts`). Ticket 71 turns it on at the Plus
 * gate, once the lawyer has reviewed the Plus edition too.
 */
export const PLUS_ON_SALE = false;
