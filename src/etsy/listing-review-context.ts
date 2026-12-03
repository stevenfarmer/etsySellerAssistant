/** Bounded, allowlisted review context. Never pass through entire Etsy records. */
export const REVIEW_SECTIONS = ['item', 'gallery', 'personalization', 'inventory'] as const;
export type ReviewSection = (typeof REVIEW_SECTIONS)[number];
type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as RecordValue) : undefined;
const text = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value.slice(0, 500) : null;
const number = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const bool = (value: unknown) => (typeof value === 'boolean' ? value : null);

export function etsyMediaUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !url.hostname.endsWith('.etsystatic.com')
    )
      return null;
    return url.origin + url.pathname;
  } catch {
    return null;
  }
}

function list<T>(value: unknown, limit: number, project: (item: RecordValue) => T) {
  if (!Array.isArray(value)) return { status: 'unavailable', items: [] } as const;
  const rows = value.slice(0, limit).flatMap((entry: unknown) => {
    const row = record(entry);
    return row ? [project(row)] : [];
  });
  return {
    status: rows.length || !value.length ? ('reported' as const) : ('unavailable' as const),
    items: rows,
    truncated: value.length > limit || rows.length !== Math.min(value.length, limit),
  };
}

export function projectReviewContext(
  value: RecordValue,
  sections: readonly ReviewSection[],
  inventory?: unknown,
) {
  return {
    ...(sections.includes('item')
      ? {
          item: {
            type: text(value.listing_type),
            whoMade: text(value.who_made),
            whenMade: text(value.when_made),
            isSupply: bool(value.is_supply),
            materials: Array.isArray(value.materials)
              ? value.materials.slice(0, 20).flatMap((material: unknown) => text(material) ?? [])
              : null,
            processing: {
              minDays: number(value.processing_min),
              maxDays: number(value.processing_max),
            },
            dimensions: {
              length: number(value.item_length),
              width: number(value.item_width),
              height: number(value.item_height),
              unit: text(value.item_dimensions_unit),
            },
            weight: { value: number(value.item_weight), unit: text(value.item_weight_unit) },
          },
        }
      : {}),
    ...(sections.includes('gallery')
      ? {
          gallery: {
            images: list(value.images, 20, (image) => ({
              rank: number(image.rank),
              altText: text(image.alt_text),
              previewUrl: etsyMediaUrl(image.url_570xN ?? image.url_fullxfull),
            })),
            videos: list(value.videos, 5, (video) => ({
              width: number(video.width),
              height: number(video.height),
              state: text(video.video_state),
              thumbnailUrl: etsyMediaUrl(video.thumbnail_url),
              playbackUrl: etsyMediaUrl(video.video_url),
            })),
          },
        }
      : {}),
    ...(sections.includes('personalization')
      ? {
          personalization: list(
            record(value.personalization)?.personalization_questions,
            5,
            (question) => ({
              type: text(question.question_type),
              prompt: text(question.question_text),
              instructions: text(question.instructions),
              required: bool(question.required),
              maxCharacters: number(question.max_allowed_characters),
              maxFiles: number(question.max_allowed_files),
              options: list(question.options, 30, (option) => ({ label: text(option.label) })),
            }),
          ),
        }
      : {}),
    ...(sections.includes('inventory')
      ? {
          inventory: list(record(inventory)?.products, 25, (product) => ({
            deleted: bool(product.is_deleted),
            options: list(product.property_values, 5, (option) => ({
              name: text(option.property_name),
              values: Array.isArray(option.values)
                ? option.values.slice(0, 12).flatMap((value: unknown) => text(value) ?? [])
                : null,
            })),
            offerings: list(product.offerings, 10, (offering) => ({
              enabled: bool(offering.is_enabled),
              deleted: bool(offering.is_deleted),
              quantity: number(offering.quantity),
            })),
          })),
        }
      : {}),
  };
}

export type ListingReviewContext = ReturnType<typeof projectReviewContext>;
