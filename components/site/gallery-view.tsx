"use client";
// Gallery grid, filter chips and lightbox (plan section 21).
//
// - Filters: one chip group for the act and one for the type of event, only
//   with values that occur among the items. Chips are toggle buttons
//   (aria-pressed); the number of items shown is announced.
// - Lightbox: a modal <dialog>. Escape closes it, the left and right arrow
//   keys move, and Tab stays inside it (focus trap). Closing returns focus to
//   the item that opened it.
// - Videos: a poster (or a plain dark area) with a play button. The embed
//   (youtube-nocookie.com, or Vimeo with "do not track") is only added to the
//   page after the visitor presses play (section 14).
import Image from "next/image";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { PublicGalleryItem } from "@/lib/gallery";

export interface GalleryViewProps {
  items: PublicGalleryItem[];
  /** Act id to its name in the page's language. */
  actNames: Record<string, string>;
  /** Chips to offer; omit for no filters (home page). */
  filters?: { acts: string[]; eventTypes: string[] };
  /** Load the first row at once (the gallery page, where it is above the fold); the rest lazily. */
  eagerFirstRow?: boolean;
}

const chip =
  "inline-flex min-h-11 items-center rounded-button border px-4 text-sm aria-pressed:border-accent aria-pressed:bg-accent aria-pressed:font-semibold aria-pressed:text-bg border-divider text-text hover:border-muted";

function PlayIcon({ className = "h-8 w-8" }: { className?: string }) {
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" className={className} fill="currentColor">
      <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z" />
    </svg>
  );
}

export function GalleryView({ items, actNames, filters, eagerFirstRow = false }: GalleryViewProps) {
  const t = useTranslations("Gallery");
  const [act, setAct] = useState<string | null>(null);
  const [eventType, setEventType] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const tiles = useRef<(HTMLButtonElement | null)[]>([]);
  const opener = useRef<number | null>(null);
  const filterId = useId();

  const visible = useMemo(
    () => items.filter((i) => (act === null || i.actId === act) && (eventType === null || i.eventType === eventType)),
    [items, act, eventType],
  );

  const eventLabel = useCallback((key: string) => (t.has(`eventTypes.${key}`) ? t(`eventTypes.${key}`) : key), [t]);
  const label = useCallback(
    (item: PublicGalleryItem, n: number) => {
      if (item.kind === "video") return item.caption ? t("videoLabel", { caption: item.caption }) : t("videoUntitled", { number: n });
      return item.caption || t("photoUntitled", { number: n });
    },
    [t],
  );

  const close = useCallback(() => {
    setOpen(null);
    const back = opener.current;
    opener.current = null;
    if (back !== null) requestAnimationFrame(() => tiles.current[back]?.focus());
  }, []);

  const showFilters = !!filters && (filters.acts.length > 0 || filters.eventTypes.length > 0);

  return (
    <div>
      {showFilters && (
        <div role="group" aria-label={t("filters")} className="mt-8 space-y-4" data-testid="gallery-filters">
          {filters.acts.length > 0 && (
            <fieldset>
              <legend className="text-xs font-semibold uppercase tracking-[0.2em] text-text-secondary">{t("filterAct")}</legend>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" className={chip} aria-pressed={act === null} onClick={() => setAct(null)}>
                  {t("all")}
                </button>
                {filters.acts.map((a) => (
                  <button key={a} type="button" className={chip} aria-pressed={act === a} onClick={() => setAct(act === a ? null : a)}>
                    {actNames[a] ?? a}
                  </button>
                ))}
              </div>
            </fieldset>
          )}
          {filters.eventTypes.length > 0 && (
            <fieldset>
              <legend className="text-xs font-semibold uppercase tracking-[0.2em] text-text-secondary">{t("filterEvent")}</legend>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" className={chip} aria-pressed={eventType === null} onClick={() => setEventType(null)}>
                  {t("all")}
                </button>
                {filters.eventTypes.map((e) => (
                  <button key={e} type="button" className={chip} aria-pressed={eventType === e} onClick={() => setEventType(eventType === e ? null : e)}>
                    {eventLabel(e)}
                  </button>
                ))}
              </div>
            </fieldset>
          )}
          <p id={filterId} aria-live="polite" className="text-sm text-text-secondary" data-testid="gallery-count">
            {t("shown", { count: visible.length })}
          </p>
        </div>
      )}

      {visible.length === 0 ? (
        <p className="mt-8 text-text-secondary">{t("noMatch")}</p>
      ) : (
        <ul className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3" data-testid="gallery-grid">
          {visible.map((item, i) => (
            <li key={item.id} data-id={item.id} data-kind={item.kind}>
              <button
                type="button"
                ref={(el) => {
                  tiles.current[i] = el;
                }}
                onClick={() => {
                  opener.current = i;
                  setOpen(i);
                }}
                aria-label={item.kind === "video" ? label(item, i + 1) : undefined}
                className="group relative block aspect-[4/3] w-full overflow-hidden rounded-card border border-divider bg-surface"
              >
                {item.src ? (
                  <Image
                    src={item.src}
                    alt={item.kind === "video" ? "" : label(item, i + 1)}
                    width={item.width ?? 1200}
                    height={item.height ?? 900}
                    sizes="(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
                    loading={eagerFirstRow && i < 3 ? "eager" : "lazy"}
                    className="h-full w-full object-cover"
                  />
                ) : null}
                {item.kind === "video" && (
                  <span className="absolute inset-0 flex items-center justify-center">
                    <span className="flex h-16 w-16 items-center justify-center rounded-full bg-accent text-bg">
                      <PlayIcon />
                    </span>
                    <span aria-hidden="true" className="absolute bottom-3 left-3 rounded-button bg-bg/90 px-2 py-1 text-xs font-semibold uppercase tracking-widest text-text">
                      {t("video")}
                    </span>
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}

      {open !== null && visible[open] && (
        <Lightbox
          items={visible}
          index={open}
          onMove={setOpen}
          onClose={close}
          label={label}
          actNames={actNames}
          eventLabel={eventLabel}
        />
      )}
    </div>
  );
}

const FOCUSABLE = 'a[href], button:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])';

function Lightbox({
  items,
  index,
  onMove,
  onClose,
  label,
  actNames,
  eventLabel,
}: {
  items: PublicGalleryItem[];
  index: number;
  onMove: (i: number) => void;
  onClose: () => void;
  label: (item: PublicGalleryItem, n: number) => string;
  actNames: Record<string, string>;
  eventLabel: (key: string) => string;
}) {
  const t = useTranslations("Gallery");
  const ref = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [playing, setPlaying] = useState<string | null>(null);
  const item = items[index];
  const many = items.length > 1;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    closeButton.current?.focus();
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = "hidden";
    return () => {
      root.style.overflow = before;
    };
  }, []);

  useEffect(() => {
    // Focus goes to the video area, not into the player: a cross-origin iframe keeps
    // Escape and the arrow keys to itself, so the lightbox could not be closed or
    // moved from the keyboard. The player is the next Tab stop.
    if (playing === item.id) stage.current?.focus();
  }, [playing, item.id]);

  const move = (step: number) => {
    setPlaying(null);
    onMove((index + step + items.length) % items.length);
  };

  function onKeyDown(e: KeyboardEvent<HTMLDialogElement>) {
    if (e.key === "ArrowRight" && many) {
      e.preventDefault();
      move(1);
    } else if (e.key === "ArrowLeft" && many) {
      e.preventDefault();
      move(-1);
    } else if (e.key === "Tab") {
      // Focus trap: Tab and Shift+Tab wrap around inside the dialog.
      const focusable = Array.from(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !ref.current?.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !ref.current?.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  const tags = [item.actId ? (actNames[item.actId] ?? item.actId) : null, item.eventType ? eventLabel(item.eventType) : null].filter(Boolean);
  const host = item.video ? t(`hosts.${item.video.host}`) : "";
  const name = label(item, index + 1);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClose={onClose}
      className="m-0 h-dvh max-h-none w-screen max-w-none overflow-y-auto bg-bg/95 p-0 text-text backdrop:bg-black/80"
      data-testid="lightbox"
    >
      <div className="mx-auto flex min-h-full max-w-6xl flex-col px-4 py-4">
        <div className="flex items-center justify-between gap-4">
          <h2 id={titleId} className="text-sm text-text-secondary">
            <span className="sr-only">{t("viewer")}: </span>
            <span data-testid="lightbox-position">{t("position", { current: index + 1, total: items.length })}</span>
          </h2>
          <button ref={closeButton} type="button" onClick={onClose} className="inline-flex min-h-11 items-center rounded-button border border-divider px-4 hover:border-muted">
            {t("close")}
          </button>
        </div>

        <figure className="flex flex-1 flex-col items-center justify-center py-4">
          {item.kind === "image" && item.src && (
            <Image
              key={item.id}
              src={item.src}
              alt={name}
              width={item.width ?? 1200}
              height={item.height ?? 900}
              sizes="100vw"
              loading="eager"
              className="h-auto max-h-[72vh] w-auto max-w-full rounded-card object-contain"
            />
          )}
          {item.kind === "video" && item.video && (
            <div
              ref={stage}
              tabIndex={-1}
              aria-label={name}
              className="relative aspect-video w-full max-w-4xl overflow-hidden rounded-card border border-divider bg-surface"
              data-testid="video-stage"
            >
              {playing === item.id ? (
                <iframe
                  src={item.video.embedUrl}
                  title={name}
                  allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
                  allowFullScreen
                  referrerPolicy="strict-origin-when-cross-origin"
                  className="absolute inset-0 h-full w-full"
                  data-testid="video-frame"
                />
              ) : (
                <>
                  {item.src && (
                    <Image src={item.src} alt="" width={item.width ?? 1280} height={item.height ?? 720} sizes="100vw" loading="eager" className="absolute inset-0 h-full w-full object-cover opacity-60" />
                  )}
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-center">
                    <button
                      type="button"
                      onClick={() => setPlaying(item.id)}
                      className="inline-flex min-h-12 items-center gap-2 rounded-button bg-accent px-6 font-semibold text-bg hover:brightness-110"
                    >
                      <PlayIcon className="h-5 w-5" />
                      {t("play")}
                    </button>
                    <p className="max-w-md rounded-button bg-bg/90 px-3 py-2 text-sm text-text">{t("playHint", { host })}</p>
                  </div>
                </>
              )}
            </div>
          )}
          <figcaption className="mt-4 max-w-3xl text-center">
            {item.caption && <span className="block text-lg">{item.caption}</span>}
            {tags.length > 0 && <span className="mt-1 block text-sm text-text-secondary">{tags.join(" · ")}</span>}
            {item.video && (
              <a href={item.video.watchUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex min-h-11 items-center text-sm text-text-secondary underline underline-offset-4 hover:text-text">
                {t("watchOn", { host })}
              </a>
            )}
          </figcaption>
        </figure>

        <div className="flex flex-wrap items-center justify-between gap-3">
          {many ? (
            <button type="button" onClick={() => move(-1)} className="inline-flex min-h-12 items-center rounded-button border border-divider px-5 hover:border-muted">
              <span aria-hidden="true" className="mr-2">
                ←
              </span>
              {t("previous")}
            </button>
          ) : (
            <span />
          )}
          <p className="hidden text-sm text-text-secondary sm:block">{t("keyboardHint")}</p>
          {many && (
            <button type="button" onClick={() => move(1)} className="inline-flex min-h-12 items-center rounded-button border border-divider px-5 hover:border-muted">
              {t("next")}
              <span aria-hidden="true" className="ml-2">
                →
              </span>
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}
