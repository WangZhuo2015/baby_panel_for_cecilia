import type { ImageContent } from "@earendil-works/pi-ai";
import { chatAttachment, inlineChatImage } from "@/lib/chat-images";
import { validateImageMagicBytes } from "@/lib/upload";
import { growdeskFetch } from "@/lib/growdesk/client";
import { BridgeError } from "@/lib/growdesk/bridge-protocol";

export function parseDataImage(raw: unknown): ImageContent | undefined {
  if (typeof raw !== "string" || raw.length > 4_000_000) return undefined;
  const match = raw.match(inlineChatImage);
  if (!match) return undefined;
  const { detectedMime } = validateImageMagicBytes(Buffer.from(match[2], "base64"));
  if (!detectedMime) return undefined;
  return { type: "image", data: match[2], mimeType: detectedMime };
}

export function chatImageList(raw: unknown, bridged: boolean): string[] {
  const images = raw == null || raw === "" ? [] : Array.isArray(raw) ? raw : [raw];
  if (images.length > 6) throw new BridgeError(400, "TOO_MANY_IMAGES", "一次最多发送 6 张图片");
  // Go validates the attachment's uploader, purpose and baby on the single
  // image claim. A JSON array of URLs does not receive that check.
  if (images.length > 1 && images.some(image => typeof image === "string" && chatAttachment.test(image))) {
    throw new BridgeError(400, "MULTIPLE_ATTACHMENTS_UNSUPPORTED", "暂时只能逐张发送附件，请保留一张图片后重试");
  }
  if (images.some(image => typeof image !== "string" ||
    (!(bridged && chatAttachment.test(image)) && !parseDataImage(image)))) {
    throw new BridgeError(400, "INVALID_CHAT_IMAGE", "图片无效，请重新上传");
  }
  return images;
}

// Called only after the session message claim. Never resolve browser input
// against a local path or use it as a network destination.
export async function resolveImageContent(
  raw: unknown, accessToken?: string, signal?: AbortSignal, fetchApi = growdeskFetch,
): Promise<ImageContent | undefined> {
  const id = typeof raw === "string" && chatAttachment.exec(raw)?.[1];
  if (!id || !accessToken) return parseDataImage(raw);
  const result = await fetchApi(`/api/v1/attachments/${id}/content`, {
    accessToken, signal, responseType: "stream", timeoutMs: 30_000,
  });
  if (!result.ok || !result.response?.body) return undefined;
  const reader = result.response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 8 * 1024 * 1024) return undefined;
      chunks.push(value);
    }
    const bytes = Buffer.concat(chunks);
    const { detectedMime } = validateImageMagicBytes(bytes);
    if (detectedMime) return { type: "image", data: bytes.toString("base64"), mimeType: detectedMime };
  } finally {
    await reader.cancel().catch(() => {});
  }
}
