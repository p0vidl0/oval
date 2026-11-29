import { getServerSession } from "@/lib/auth/session";
import type { FeedLiveCard } from "@/lib/feed/feed-live-card";
import {
  buildFeedLiveCard,
  changePostUserNote,
  formatTimeChangeFromMeta,
} from "@/lib/feed/feed-live-card";
import { loadRentalSnapshots } from "@/lib/feed/feed-rental";
import { listImagesForPost } from "@/lib/feed/post-images";
import {
  getLiveAnnouncementsBySession,
  getPublishedFeedPostById,
  getTrainingSessionForPost,
} from "@/lib/feed/queries";
import type { FeedPostMeta } from "@/lib/feed/types";
import {
  countActiveRegistrations,
  getUserRegistrationAnyStatus,
  getUserRegistrationForSession,
} from "@/lib/training/registrations";
import { uploadPublicUrl } from "@/lib/uploads/storage";

export async function loadFeedLiveCardForPost(
  postId: string,
): Promise<FeedLiveCard | null> {
  const post = await getPublishedFeedPostById(postId);
  if (!post) return null;

  const session = await getServerSession();
  const training = await getTrainingSessionForPost(post);

  let activeCount = 0;
  if (training) {
    activeCount = await countActiveRegistrations(training.id);
  }

  const userReg =
    session && training
      ? await getUserRegistrationForSession(session.user.id, training.id)
      : null;

  const images = await listImagesForPost(post.id);
  const gallery = images.map((img) => ({
    src: uploadPublicUrl(img.storageKey),
    alt: img.alt,
  }));

  const meta = (post.meta ?? {}) as FeedPostMeta;
  const eventDate =
    post.type === "race" && meta.eventStartsAt
      ? new Date(meta.eventStartsAt)
      : null;
  const timeChange = formatTimeChangeFromMeta(
    post.type,
    meta,
    training?.startsAt,
  );
  const rentalBySession =
    session && training && post.type === "training_announcement"
      ? await loadRentalSnapshots(session.user.id, [training.id])
      : null;

  return buildFeedLiveCard({
    post,
    training: training ?? null,
    activeCount,
    gallery,
    imageCount: images.length,
    timeChange,
    eventDate,
    isLoggedIn: Boolean(session),
    userRegistration: userReg
      ? { id: userReg.id, paymentState: userReg.paymentState }
      : null,
    announcementPostSlug: training
      ? ((await getLiveAnnouncementsBySession([training.id])).get(training.id)
          ?.slug ?? null)
      : null,
    userNote:
      session && training && post.type !== "training_announcement"
        ? changePostUserNote(
            post.type,
            await getUserRegistrationAnyStatus(session.user.id, training.id),
          )
        : undefined,
    rental: training ? (rentalBySession?.get(training.id) ?? null) : null,
  });
}
