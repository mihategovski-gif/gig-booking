// One approved review (plan sections 9.1 and 11): stars, the text, the display
// name, event type, acts, month of the gig and the artist's reply. Everything
// the client typed is rendered as plain text (React escapes it).
import { getTranslations } from "next-intl/server";
import type { Locale } from "@/i18n/routing";
import { bookingFormatter } from "@/lib/email-templates";
import type { PublicReview } from "@/lib/reviews";
import type { Act } from "@/lib/types";
import { Stars } from "./stars";

export async function ReviewCard({
  review,
  locale,
  ctx,
}: {
  review: PublicReview;
  locale: Locale;
  ctx: { zone: string; acts: Pick<Act, "id" | "nameMk" | "nameEn">[] };
}) {
  const t = await getTranslations({ locale, namespace: "Reviews" });
  const c = await getTranslations({ locale, namespace: "Calendar" });
  const f = bookingFormatter(locale, ctx);
  const gig = review.gigStart.setZone(ctx.zone);
  const month = c("monthYear", { month: c(`months.${gig.month}` as "months.1"), year: gig.year });
  return (
    <figure className="flex h-full flex-col rounded-card border border-divider bg-surface p-6" data-testid="review-card">
      <Stars rating={review.rating} label={t("stars", { rating: review.rating })} />
      <blockquote className="mt-4 flex-1 whitespace-pre-line break-words">{review.body}</blockquote>
      <figcaption className="mt-4">
        <span className="block font-semibold">{review.displayName}</span>
        <span className="block text-sm text-text-secondary">
          {[review.eventType, f.acts(review.actIds), month].filter(Boolean).join(" · ")}
        </span>
      </figcaption>
      {review.artistReply && (
        <div className="mt-4 border-l-2 border-accent pl-4">
          <p className="text-sm text-text-secondary">{t("reply")}</p>
          <p className="mt-1 whitespace-pre-line break-words">{review.artistReply}</p>
        </div>
      )}
    </figure>
  );
}
