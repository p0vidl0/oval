import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminBanner } from "@/components/admin/admin-badges";
import { PublicationEditor } from "@/components/admin/publication-editor";
import { BackLink } from "@/components/nl/ui";
import { createPublication } from "@/lib/admin/feed-actions";
import { isTelegramChannelPublishConfigured } from "@/lib/bots/telegram/channel-config";
import { isOnlinePaymentToggleDisabled } from "@/lib/config/online-payment-toggle";
import {
  getAnnouncementForSession,
  getTrainingSessionById,
} from "@/lib/feed/queries";
import { pageDocumentTitle } from "@/lib/site/public-origin";

type Props = { searchParams: Promise<{ session?: string; error?: string }> };

export async function generateMetadata({
  searchParams,
}: Props): Promise<Metadata> {
  const { session: sessionId } = await searchParams;
  return {
    title: {
      absolute: pageDocumentTitle(
        sessionId ? "Анонс тренировки" : "Новая новость",
      ),
    },
  };
}

/** Новость, либо анонс к существующей тренировке (`?session=`). */
export default async function NewPublicationPage({ searchParams }: Props) {
  const { session: sessionId, error } = await searchParams;
  const training = sessionId ? await getTrainingSessionById(sessionId) : null;
  if (sessionId && !training) notFound();
  const existing = training
    ? await getAnnouncementForSession(training.id)
    : null;

  return (
    <main>
      <BackLink
        href={training ? `/admin/sessions/${training.id}` : "/admin/posts"}
      >
        {training ? training.title : "Публикации"}
      </BackLink>
      <h1
        className="nl-page-title nl-page-title--admin"
        style={{ marginTop: "var(--space-4)" }}
      >
        {training ? "Анонс тренировки" : "Новая новость"}
      </h1>
      {error ? <AdminBanner tone="error">{error}</AdminBanner> : null}
      {existing ? (
        <p className="caption">
          У тренировки уже есть анонс —{" "}
          <Link href={`/admin/posts/${existing.id}`}>открыть</Link>.
        </p>
      ) : (
        <PublicationEditor
          action={createPublication}
          mode={training ? "announcement" : "news"}
          training={training}
          telegramChannelPublish={isTelegramChannelPublishConfigured()}
          onlinePaymentToggleDisabled={isOnlinePaymentToggleDisabled()}
        />
      )}
      {!training ? (
        <p
          className="caption"
          style={{ color: "var(--ink-muted)", marginTop: "var(--space-4)" }}
        >
          Анонс тренировки создаётся вместе с тренировкой —{" "}
          <Link href="/admin/sessions/new">добавить тренировку</Link>. Перенос и
          отмена — из карточки тренировки.
        </p>
      ) : null}
    </main>
  );
}
