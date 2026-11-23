import { formatDayMonthRu } from "@/lib/format/datetime";

/** Название позиции в чеке и в `Description` Init. */
export function formatTbankTrainingItemName(
  title: string,
  startsAt: Date,
): string {
  const trimmed = title.trim();
  return `${formatDayMonthRu(startsAt)} ${trimmed}`;
}
