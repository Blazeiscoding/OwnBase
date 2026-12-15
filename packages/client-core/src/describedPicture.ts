// Uploading reads this, and it is in the first download.

/** A picture as the composer sends it: a file that carries what it shows, in the sender's words. */
export interface DescribedPicture extends File {
  readonly description: string;
}

/**
 * The same picture, carrying `description`; the picture without one when the
 * words are only spaces. A new File, so the composer swaps it in for the old.
 */
export function describedPicture(file: File, description: string): File {
  const plain = new File([file], file.name, { type: file.type, lastModified: file.lastModified });
  const words = description.trim();
  return words ? Object.assign(plain, { description: words }) : plain;
}

/** What a picture shows, as its sender described it; null when they did not. */
export function descriptionOf(file: Blob): string | null {
  const description = (file as Partial<DescribedPicture>).description;
  return typeof description === "string" && description ? description : null;
}
