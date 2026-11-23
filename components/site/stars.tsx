// Star rating display (reviews). The label says the rating in words, so it is
// never carried by colour alone: filled and empty stars also differ in shape.

function StarIcon({ filled }: { filled: boolean }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      className={`h-5 w-5 ${filled ? "text-accent" : "text-muted"}`}
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
    >
      <path d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z" />
    </svg>
  );
}

/**
 * Five stars, `rating` of them filled (rounded to a whole star). `label` is
 * read out instead; null when the text next to the stars already says it.
 */
export function Stars({ rating, label, className = "" }: { rating: number; label: string | null; className?: string }) {
  const full = Math.max(0, Math.min(5, Math.round(rating)));
  const a11y = label === null ? { "aria-hidden": true as const } : { role: "img", "aria-label": label };
  return (
    <span {...a11y} className={`inline-flex items-center gap-0.5 ${className}`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <StarIcon key={i} filled={i <= full} />
      ))}
    </span>
  );
}

export { StarIcon };
