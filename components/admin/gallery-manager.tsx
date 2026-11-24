"use client";
// Admin, Gallery (plan section 21): upload a photo, add a video link, and for
// each item edit the captions, act, event type and order, publish or
// unpublish, change a video's poster, delete. The server checks everything
// again; a photo without a caption in both languages cannot be published.
// Photos and posters are shrunk in the browser before they are sent
// (prepare-photo.ts), so uploads stay under the host's request size limit.
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, type FormEvent } from "react";
import type { AdminGalleryJson } from "@/lib/gallery-api";
import type { VideoHost } from "@/lib/types";
import { preparePhoto } from "./prepare-photo";
import { alertText, btnDanger, btnPrimary, btnSecondary, card, input, label, sectionLabel, sendJson, type ApiReply } from "./ui";

type Option = { id: string; name: string };

interface Fields {
  captionMk: string;
  captionEn: string;
  actId: string;
  eventType: string;
  sortOrder: string;
  isPublished: boolean;
}

const EMPTY: Fields = { captionMk: "", captionEn: "", actId: "", eventType: "", sortOrder: "0", isPublished: false };
const HOST_NAMES: Record<VideoHost, string> = { youtube: "YouTube", vimeo: "Vimeo" };

const dialogClass =
  "m-auto max-h-[calc(100vh-2rem)] w-[min(36rem,calc(100vw-2rem))] overflow-y-auto rounded-card border border-divider bg-surface p-6 text-text backdrop:bg-black/70";

const hasBothCaptions = (f: Pick<Fields, "captionMk" | "captionEn">) => f.captionMk.trim() !== "" && f.captionEn.trim() !== "";

/** JSON body for the item's fields. */
function fieldsJson(f: Fields) {
  return {
    captionMk: f.captionMk,
    captionEn: f.captionEn,
    actId: f.actId || null,
    eventType: f.eventType || null,
    sortOrder: Number(f.sortOrder) || 0,
    isPublished: f.isPublished,
  };
}

/**
 * Checks and shrinks a chosen photo in the browser. A failure comes back as a
 * reply with status -1 (nothing was sent), for the same error texts.
 */
async function prepare(file: File, maxMb: number): Promise<{ file: File } | { reply: ApiReply }> {
  const prepared = await preparePhoto(file, maxMb * 1024 * 1024);
  if (prepared.ok) return { file: prepared.file };
  return { reply: { status: -1, body: prepared.reason === "file_too_large" ? { error: prepared.reason, maxMb } : { error: prepared.reason } } };
}

/** Sends a multipart form. status 0 means the request did not reach the server. */
async function sendForm(url: string, form: FormData): Promise<ApiReply> {
  try {
    const res = await fetch(url, { method: "POST", body: form, cache: "no-store" });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: res.status, body: json };
  } catch {
    return { status: 0, body: {} };
  }
}

function useErrorText(maxMb: number, videoHosts: VideoHost[]) {
  const t = useTranslations("Admin.gallery");
  const tc = useTranslations("Admin.common");
  const hosts = videoHosts.map((h) => HOST_NAMES[h]).join(", ");
  return (reply: ApiReply): string => {
    if (reply.status === 401) return tc("signedOut");
    const error = reply.body.error;
    switch (error) {
      case "captions_required":
      case "unsupported_type":
      case "browser_failed":
      case "unreadable_image":
      case "too_many_pixels":
      case "not_found":
        return t(`errors.${error}`);
      case "file_too_large":
        return t("errors.file_too_large", { mb: typeof reply.body.maxMb === "number" ? reply.body.maxMb : maxMb });
      case "invalid_request": {
        const fe = (reply.body.fieldErrors ?? {}) as Record<string, string[] | undefined>;
        const video = fe.videoUrl?.[0];
        if (video && ["invalid", "not_https", "unknown_host", "host_not_allowed", "not_a_video"].includes(video)) {
          return t(`errors.videoUrl.${video}`, { hosts });
        }
        if (fe.file) return t("errors.file");
        return t("errors.invalid");
      }
    }
    return tc("unknownError");
  };
}

/** Captions, act, event type, order and "publish" (shared by every form). */
function FieldsEditor({
  value,
  onChange,
  acts,
  eventTypes,
  kind,
}: {
  value: Fields;
  onChange: (patch: Partial<Fields>) => void;
  acts: Option[];
  eventTypes: Option[];
  kind: "image" | "video";
}) {
  const t = useTranslations("Admin.gallery");
  const id = useId();
  const blocked = kind === "image" && !hasBothCaptions(value);
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={label}>
          {t("captionMk")}
          <input value={value.captionMk} maxLength={200} onChange={(e) => onChange({ captionMk: e.target.value })} className={input} aria-describedby={`${id}-cap`} />
        </label>
        <label className={label}>
          {t("captionEn")}
          <input value={value.captionEn} maxLength={200} onChange={(e) => onChange({ captionEn: e.target.value })} className={input} aria-describedby={`${id}-cap`} lang="en" />
        </label>
      </div>
      <p id={`${id}-cap`} className="text-sm text-muted">
        {t("captionHint")}
      </p>
      <div className="grid gap-4 sm:grid-cols-3">
        <label className={label}>
          {t("act")}
          <select value={value.actId} onChange={(e) => onChange({ actId: e.target.value })} className={input}>
            <option value="">{t("noAct")}</option>
            {acts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          {t("eventType")}
          <select value={value.eventType} onChange={(e) => onChange({ eventType: e.target.value })} className={input}>
            <option value="">{t("noEventType")}</option>
            {eventTypes.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          {t("order")}
          <input type="number" min={-9999} max={9999} step={1} value={value.sortOrder} onChange={(e) => onChange({ sortOrder: e.target.value })} className={input} aria-describedby={`${id}-order`} />
        </label>
      </div>
      <p id={`${id}-order`} className="text-sm text-muted">
        {t("orderHint")}
      </p>
      <label className="flex min-h-11 items-center gap-2">
        <input
          type="checkbox"
          className="size-5 accent-accent"
          checked={value.isPublished && !blocked}
          disabled={blocked}
          aria-describedby={blocked ? `${id}-pub` : undefined}
          onChange={(e) => onChange({ isPublished: e.target.checked })}
        />
        {t("publish")}
      </label>
      {blocked && (
        <p id={`${id}-pub`} className="text-sm text-text-secondary">
          {t("publishNeedsCaptions")}
        </p>
      )}
    </div>
  );
}

export function GalleryManager({
  items,
  acts,
  eventTypes,
  maxMb,
  videoHosts,
}: {
  items: AdminGalleryJson[];
  acts: Option[];
  eventTypes: Option[];
  maxMb: number;
  videoHosts: VideoHost[];
}) {
  const t = useTranslations("Admin.gallery");
  const actName = (id: string | null) => (id ? (acts.find((a) => a.id === id)?.name ?? id) : null);
  const eventName = (id: string | null) => (id ? (eventTypes.find((e) => e.id === id)?.name ?? id) : null);

  return (
    <>
      <div className="mt-8 grid gap-6 xl:grid-cols-2">
        <UploadPhoto acts={acts} eventTypes={eventTypes} maxMb={maxMb} videoHosts={videoHosts} />
        <AddVideo acts={acts} eventTypes={eventTypes} maxMb={maxMb} videoHosts={videoHosts} />
      </div>

      <section className="mt-10" aria-labelledby="gallery-items">
        <h2 id="gallery-items" className={sectionLabel}>
          {t("itemsHeading")}
        </h2>
        {items.length === 0 ? (
          <p className="mt-4 text-text-secondary">{t("none")}</p>
        ) : (
          <ul className="mt-4 space-y-4">
            {items.map((item) => (
              <li key={item.id} className={card} data-testid="gallery-item" data-id={item.id} data-kind={item.kind}>
                <div className="flex flex-wrap items-start gap-4">
                  <div className="relative h-24 w-32 shrink-0 overflow-hidden rounded-button border border-divider bg-bg">
                    {item.imageUrl ? (
                      <Image src={item.imageUrl} alt="" width={item.width ?? 128} height={item.height ?? 96} sizes="128px" className="h-full w-full object-cover" />
                    ) : (
                      <span className="flex h-full items-center justify-center text-sm text-muted">{t("posterNone")}</span>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">{item.kind === "image" ? t("photo") : t("video")}</span>
                      <span
                        className={`rounded-full px-2 text-sm ${item.isPublished ? "bg-accent font-semibold text-bg" : "border border-divider text-text-secondary"}`}
                        data-testid="gallery-item-state"
                      >
                        {item.isPublished ? t("published") : t("unpublished")}
                      </span>
                    </p>
                    <p className="mt-1 break-words">
                      <span lang="mk">{item.captionMk || t("noCaption")}</span>
                      <span className="text-muted"> · </span>
                      <span lang="en">{item.captionEn || t("noCaption")}</span>
                    </p>
                    <p className="mt-1 text-sm text-text-secondary">
                      {[actName(item.actId), eventName(item.eventType), `${t("order")}: ${item.sortOrder}`].filter(Boolean).join(" · ")}
                    </p>
                    {item.videoUrl && (
                      <p className="mt-1 break-all text-sm">
                        <a href={item.videoUrl} target="_blank" rel="noopener noreferrer" className="text-text-secondary underline underline-offset-4 hover:text-text">
                          {item.videoUrl}
                        </a>
                      </p>
                    )}
                    {item.kind === "image" && !hasBothCaptions(item) && (
                      <p className={`mt-2 text-sm ${alertText}`} data-testid="gallery-captions-missing">
                        {t("captionsMissing")}
                      </p>
                    )}
                  </div>
                  <ItemActions item={item} acts={acts} eventTypes={eventTypes} maxMb={maxMb} videoHosts={videoHosts} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

type FormProps = { acts: Option[]; eventTypes: Option[]; maxMb: number; videoHosts: VideoHost[] };

function UploadPhoto({ acts, eventTypes, maxMb, videoHosts }: FormProps) {
  const t = useTranslations("Admin.gallery");
  const router = useRouter();
  const id = useId();
  const errorText = useErrorText(maxMb, videoHosts);
  const fileRef = useRef<HTMLInputElement>(null);
  const [fields, setFields] = useState<Fields>(EMPTY);
  const [busy, setBusy] = useState<false | "preparing" | "sending">(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setDone(false);
    const chosen = fileRef.current?.files?.[0];
    if (!chosen) return setError(t("errors.file"));
    setBusy("preparing");
    setError(null);
    const prepared = await prepare(chosen, maxMb);
    if ("reply" in prepared) {
      setBusy(false);
      return setError(errorText(prepared.reply));
    }
    const json = fieldsJson(fields);
    const form = new FormData();
    form.set("file", prepared.file);
    form.set("captionMk", json.captionMk);
    form.set("captionEn", json.captionEn);
    form.set("actId", json.actId ?? "");
    form.set("eventType", json.eventType ?? "");
    form.set("sortOrder", String(json.sortOrder));
    form.set("isPublished", String(json.isPublished && hasBothCaptions(fields)));
    setBusy("sending");
    const reply = await sendForm("/api/admin/gallery/upload", form);
    setBusy(false);
    if (reply.status !== 201) return setError(errorText(reply));
    setFields(EMPTY);
    if (fileRef.current) fileRef.current.value = "";
    setDone(true);
    router.refresh();
  }

  return (
    <form onSubmit={submit} className={card} aria-labelledby={`${id}-h`} data-testid="gallery-upload">
      <h2 id={`${id}-h`} className="font-display text-2xl">
        {t("uploadHeading")}
      </h2>
      <p id={`${id}-hint`} className="mt-2 text-sm text-text-secondary">
        {t("uploadHint", { mb: maxMb })}
      </p>
      <label className={`${label} mt-4`}>
        {t("file")}
        <input
          ref={fileRef}
          type="file"
          name="file"
          accept="image/jpeg,image/png,image/webp"
          required
          aria-describedby={`${id}-hint`}
          className={`${input} file:mr-3 file:rounded-button file:border-0 file:bg-surface file:px-3 file:py-1 file:text-text`}
          onChange={() => {
            setError(null);
            setDone(false);
          }}
        />
      </label>
      <div className="mt-4">
        <FieldsEditor value={fields} onChange={(p) => setFields((f) => ({ ...f, ...p }))} acts={acts} eventTypes={eventTypes} kind="image" />
      </div>
      <div aria-live="polite">
        {error && (
          <p role="alert" className={`mt-4 ${alertText}`}>
            {error}
          </p>
        )}
        {done && <p className="mt-4 text-text">{t("uploaded")}</p>}
      </div>
      <button type="submit" className={`${btnPrimary} mt-6`} disabled={busy !== false}>
        {busy === "preparing" ? t("preparing") : busy === "sending" ? t("uploading") : t("upload")}
      </button>
    </form>
  );
}

function AddVideo({ acts, eventTypes, maxMb, videoHosts }: FormProps) {
  const t = useTranslations("Admin.gallery");
  const router = useRouter();
  const id = useId();
  const errorText = useErrorText(maxMb, videoHosts);
  const posterRef = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState("");
  const [fields, setFields] = useState<Fields>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const hosts = videoHosts.map((h) => HOST_NAMES[h]).join(", ");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setDone(false);
    setBusy(true);
    setError(null);
    // The poster is checked and shrunk first, so a bad file stops before the video is added.
    const chosen = posterRef.current?.files?.[0];
    let poster: File | null = null;
    if (chosen) {
      const prepared = await prepare(chosen, maxMb);
      if ("reply" in prepared) {
        setBusy(false);
        return setError(errorText(prepared.reply));
      }
      poster = prepared.file;
    }
    const reply = await sendJson("/api/admin/gallery", "POST", { videoUrl: url, ...fieldsJson(fields) });
    if (reply.status !== 201) {
      setBusy(false);
      return setError(errorText(reply));
    }
    if (poster) {
      const form = new FormData();
      form.set("file", poster);
      form.set("videoId", String((reply.body.item as { id: string }).id));
      const posterReply = await sendForm("/api/admin/gallery/upload", form);
      if (posterReply.status !== 201) setError(`${t("posterNotSaved")} ${errorText(posterReply)}`);
    }
    setBusy(false);
    setUrl("");
    setFields(EMPTY);
    if (posterRef.current) posterRef.current.value = "";
    setDone(true);
    router.refresh();
  }

  return (
    <form onSubmit={submit} className={card} aria-labelledby={`${id}-h`} data-testid="gallery-video">
      <h2 id={`${id}-h`} className="font-display text-2xl">
        {t("videoHeading")}
      </h2>
      {videoHosts.length === 0 && <p className={`mt-2 ${alertText}`}>{t("noVideoHosts")}</p>}
      <label className={`${label} mt-4`}>
        {t("videoUrl")}
        <input type="url" required value={url} onChange={(e) => setUrl(e.target.value)} className={input} aria-describedby={`${id}-url`} placeholder="https://" />
      </label>
      <p id={`${id}-url`} className="mt-1 text-sm text-muted">
        {t("videoUrlHint", { hosts })}
      </p>
      <label className={`${label} mt-4`}>
        {t("poster")}
        <input
          ref={posterRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          aria-describedby={`${id}-poster`}
          className={`${input} file:mr-3 file:rounded-button file:border-0 file:bg-surface file:px-3 file:py-1 file:text-text`}
        />
      </label>
      <p id={`${id}-poster`} className="mt-1 text-sm text-muted">
        {t("posterHint")}
      </p>
      <div className="mt-4">
        <FieldsEditor value={fields} onChange={(p) => setFields((f) => ({ ...f, ...p }))} acts={acts} eventTypes={eventTypes} kind="video" />
      </div>
      <div aria-live="polite">
        {error && (
          <p role="alert" className={`mt-4 ${alertText}`}>
            {error}
          </p>
        )}
        {done && <p className="mt-4 text-text">{t("videoAdded")}</p>}
      </div>
      <button type="submit" className={`${btnPrimary} mt-6`} disabled={busy}>
        {busy ? t("adding") : t("addVideo")}
      </button>
    </form>
  );
}

const toFields = (item: AdminGalleryJson): Fields => ({
  captionMk: item.captionMk,
  captionEn: item.captionEn,
  actId: item.actId ?? "",
  eventType: item.eventType ?? "",
  sortOrder: String(item.sortOrder),
  isPublished: item.isPublished,
});

function ItemActions({ item, acts, eventTypes, maxMb, videoHosts }: FormProps & { item: AdminGalleryJson }) {
  const t = useTranslations("Admin.gallery");
  const tc = useTranslations("Admin.common");
  const router = useRouter();
  const id = useId();
  const errorText = useErrorText(maxMb, videoHosts);
  const editRef = useRef<HTMLDialogElement>(null);
  const deleteRef = useRef<HTMLDialogElement>(null);
  const posterRef = useRef<HTMLInputElement>(null);
  const [fields, setFields] = useState<Fields>(toFields(item));
  const [removePoster, setRemovePoster] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const canPublish = item.kind === "video" || hasBothCaptions(item);

  async function togglePublish() {
    setBusy(true);
    setListError(null);
    setNotice(null);
    const reply = await sendJson(`/api/admin/gallery/${item.id}`, "PUT", { isPublished: !item.isPublished });
    setBusy(false);
    if (reply.status !== 200) return setListError(errorText(reply));
    router.refresh();
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const chosen = item.kind === "video" && !removePoster ? posterRef.current?.files?.[0] : undefined;
    let poster: File | null = null;
    if (chosen) {
      const prepared = await prepare(chosen, maxMb);
      if ("reply" in prepared) {
        setBusy(false);
        return setError(errorText(prepared.reply));
      }
      poster = prepared.file;
    }
    const body = { ...fieldsJson(fields), isPublished: fields.isPublished && (item.kind === "video" || hasBothCaptions(fields)) };
    const reply = await sendJson(`/api/admin/gallery/${item.id}`, "PUT", item.kind === "video" ? { ...body, removePoster } : body);
    if (reply.status !== 200) {
      setBusy(false);
      return setError(errorText(reply));
    }
    if (poster) {
      const form = new FormData();
      form.set("file", poster);
      form.set("videoId", item.id);
      const posterReply = await sendForm("/api/admin/gallery/upload", form);
      if (posterReply.status !== 201) {
        setBusy(false);
        return setError(errorText(posterReply));
      }
    }
    setBusy(false);
    editRef.current?.close();
    setNotice(t("saved"));
    router.refresh();
  }

  async function remove() {
    setBusy(true);
    setError(null);
    const reply = await sendJson(`/api/admin/gallery/${item.id}`, "DELETE", {});
    setBusy(false);
    if (reply.status === 200 || reply.status === 404) {
      deleteRef.current?.close();
      if (reply.body.fileRemoved === false) setNotice(t("fileNotRemoved"));
      router.refresh();
      return;
    }
    setError(errorText(reply));
  }

  return (
    <div className="flex w-full flex-col gap-2 sm:w-auto">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={btnSecondary.replace("min-h-12", "min-h-11")}
          onClick={() => {
            setFields(toFields(item));
            setRemovePoster(false);
            setError(null);
            setNotice(null);
            editRef.current?.showModal();
          }}
        >
          {t("edit")}
        </button>
        <button
          type="button"
          className={btnSecondary.replace("min-h-12", "min-h-11")}
          onClick={() => void togglePublish()}
          disabled={busy || (!item.isPublished && !canPublish)}
          aria-describedby={!item.isPublished && !canPublish ? `${id}-blocked` : undefined}
        >
          {item.isPublished ? t("unpublishAction") : t("publishAction")}
        </button>
        <button
          type="button"
          className={btnDanger}
          onClick={() => {
            setError(null);
            deleteRef.current?.showModal();
          }}
        >
          {t("delete")}
        </button>
      </div>
      {!item.isPublished && !canPublish && (
        <span id={`${id}-blocked`} className="sr-only">
          {t("captionsMissing")}
        </span>
      )}
      <div aria-live="polite">
        {listError && (
          <p role="alert" className={`text-sm ${alertText}`}>
            {listError}
          </p>
        )}
        {notice && <p className="text-sm text-text">{notice}</p>}
      </div>

      <dialog ref={editRef} aria-labelledby={`${id}-edit`} className={dialogClass}>
        <form onSubmit={save}>
          <h2 id={`${id}-edit`} className="font-display text-2xl">
            {t("editTitle")}: {item.kind === "image" ? t("photo") : t("video")}
          </h2>
          <div className="mt-4">
            <FieldsEditor value={fields} onChange={(p) => setFields((f) => ({ ...f, ...p }))} acts={acts} eventTypes={eventTypes} kind={item.kind} />
          </div>
          {item.kind === "video" && (
            <div className="mt-4 space-y-2">
              <label className={label}>
                {t("changePoster")}
                <input
                  ref={posterRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  disabled={removePoster}
                  className={`${input} file:mr-3 file:rounded-button file:border-0 file:bg-surface file:px-3 file:py-1 file:text-text`}
                />
              </label>
              {item.imageUrl && (
                <label className="flex min-h-11 items-center gap-2">
                  <input type="checkbox" className="size-5 accent-accent" checked={removePoster} onChange={(e) => setRemovePoster(e.target.checked)} />
                  {t("removePoster")}
                </label>
              )}
            </div>
          )}
          {error && (
            <p role="alert" className={`mt-4 ${alertText}`}>
              {error}
            </p>
          )}
          <div className="mt-6 flex flex-wrap gap-3">
            <button type="button" className={btnSecondary} onClick={() => editRef.current?.close()} disabled={busy}>
              {tc("back")}
            </button>
            <button type="submit" className={btnPrimary} disabled={busy}>
              {busy ? t("saving") : t("save")}
            </button>
          </div>
        </form>
      </dialog>

      <dialog ref={deleteRef} aria-labelledby={`${id}-del`} className={dialogClass}>
        <h2 id={`${id}-del`} className="font-display text-2xl">
          {t("deleteTitle")}
        </h2>
        <p className="mt-2 break-words">{item.captionMk || item.captionEn || item.videoUrl || t("photo")}</p>
        <p className="mt-2 text-text-secondary">{t("deleteIntro")}</p>
        {error && (
          <p role="alert" className={`mt-4 ${alertText}`}>
            {error}
          </p>
        )}
        <div className="mt-6 flex flex-wrap gap-3">
          <button type="button" className={btnSecondary} onClick={() => deleteRef.current?.close()} disabled={busy}>
            {tc("back")}
          </button>
          <button type="button" className={btnPrimary} onClick={() => void remove()} disabled={busy}>
            {busy ? tc("loading") : t("confirmDelete")}
          </button>
        </div>
      </dialog>
    </div>
  );
}
