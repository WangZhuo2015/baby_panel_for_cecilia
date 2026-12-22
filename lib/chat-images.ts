// Only same-origin private attachment routes or bounded raster data may be displayed.
export const chatAttachment = /^\/api\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
export const inlineChatImage = /^data:(image\/(?:png|jpe?g|webp|heic|heif));base64,([A-Za-z0-9+/=]+)$/i;

export function isChatPreview(value: unknown): value is string {
  return typeof value === "string" && value.length <= 4_000_000 && (
    chatAttachment.test(value) || inlineChatImage.test(value) ||
    /^\/uploads\/medical\/[a-z0-9_-]+\.(?:png|jpe?g|webp|heic|heif)$/i.test(value)
  );
}
