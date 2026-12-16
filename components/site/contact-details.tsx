// The contact email and phone from settings (plan section 24), shown where a
// client is asked to get in touch. Each one that is empty is left out; with
// neither set, nothing is shown.
import { getTranslations } from "next-intl/server";

export async function ContactDetails({
  locale,
  email,
  phone,
  className = "",
}: {
  locale: "mk" | "en";
  email: string | null;
  phone: string | null;
  className?: string;
}) {
  if (!email && !phone) return null;
  const t = await getTranslations({ locale, namespace: "Contact" });
  return (
    <ul className={`space-y-1 ${className}`} data-testid="contact-details">
      {email && (
        <li>
          {t("email")}:{" "}
          <a href={`mailto:${email}`} className="break-all font-semibold text-text underline underline-offset-4 hover:no-underline">
            {email}
          </a>
        </li>
      )}
      {phone && (
        <li>
          {t("phone")}:{" "}
          <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className="font-semibold text-text underline underline-offset-4 hover:no-underline">
            {phone}
          </a>
        </li>
      )}
    </ul>
  );
}
