// Small inline icons. Decorative: always next to text that says the same.

/** Generic external-link icon (plan section 15: no platform logos). */
export function ExternalLinkIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M14 4h6v6" />
      <path d="M20 4 11 13" />
      <path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" />
    </svg>
  );
}

/** Act icon: a record for DJ (secondary accent, plan section 15), keys for piano. */
export function ActIcon({ actId, className = "h-10 w-10" }: { actId: string; className?: string }) {
  if (actId === "dj") {
    return (
      <svg aria-hidden="true" focusable="false" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.5" className={`${className} text-accent-2`}>
        <circle cx="24" cy="24" r="19" />
        <circle cx="24" cy="24" r="7" />
        <circle cx="24" cy="24" r="1.5" fill="currentColor" />
        <path d="M24 9a15 15 0 0 1 15 15" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.5" className={`${className} text-accent`}>
      <rect x="5" y="10" width="38" height="28" rx="3" />
      <path d="M14 10v28M24 10v28M34 10v28" />
      <path d="M11 10v15h6V10M21 10v15h6V10M31 10v15h6V10" fill="currentColor" stroke="none" />
    </svg>
  );
}
