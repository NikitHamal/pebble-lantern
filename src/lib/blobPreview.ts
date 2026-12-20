export function canvasToBlobUrl(
  canvas: Pick<HTMLCanvasElement, "toBlob">,
  type = "image/jpeg",
  quality = 0.9
): Promise<string> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error("Failed to encode page preview image."));
          return;
        }
        resolve(URL.createObjectURL(blob));
      },
      type,
      quality
    );
  });
}

export interface BlobUrlOwner {
  liveImageUrl: string | null;
  pages: Record<number, { imageUrl: string }>;
}

export function collectBlobUrls(docs: readonly BlobUrlOwner[]): Set<string> {
  const urls = new Set<string>();
  for (const doc of docs) {
    if (doc.liveImageUrl?.startsWith("blob:")) {
      urls.add(doc.liveImageUrl);
    }
    for (const page of Object.values(doc.pages)) {
      if (page.imageUrl.startsWith("blob:")) {
        urls.add(page.imageUrl);
      }
    }
  }
  return urls;
}

export function revokeRemovedBlobUrls(
  previousUrls: ReadonlySet<string>,
  currentUrls: ReadonlySet<string>
): string[] {
  const revoked: string[] = [];
  for (const url of previousUrls) {
    if (!currentUrls.has(url)) {
      URL.revokeObjectURL(url);
      revoked.push(url);
    }
  }
  return revoked;
}
