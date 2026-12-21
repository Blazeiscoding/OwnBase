import { PICTURE_PREVIEW_HEIGHT, PICTURE_PREVIEW_WIDTH } from "@ownbase/protocol";

/**
 * Makes a picture's smaller copy (O22), which places that show it small
 * fetch instead of the picture: at most 760 by 600, twice the box a message
 * shows a picture in. Loaded only when a picture is sent, so none of it is in
 * the first screen's code.
 *
 * The picture is turned upright as its EXIF says (`from-image`, the default,
 * asked for by name), so the copy's size is the one the picture is shown at.
 * WebP where the browser writes it; JPEG for a JPEG where it does not, since
 * a PNG would lose transparency as a JPEG and is no smaller as a PNG.
 *
 * Null for a picture the browser cannot open, one already small enough
 * (at most `smallBytes` and within the copy's size), and one the copy would
 * barely be smaller than.
 */
export async function makePicturePreview(file: Blob, smallBytes: number): Promise<Blob | null> {
  if (typeof createImageBitmap !== "function") return null;
  let picture: ImageBitmap;
  try {
    picture = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return null;
  }
  try {
    const { width, height } = picture;
    if (
      file.size <= smallBytes &&
      width <= PICTURE_PREVIEW_WIDTH &&
      height <= PICTURE_PREVIEW_HEIGHT
    )
      return null;
    const scale = Math.min(PICTURE_PREVIEW_WIDTH / width, PICTURE_PREVIEW_HEIGHT / height, 1);
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const canvas = canvasOf(w, h);
    const context = canvas?.getContext("2d") as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null
      | undefined;
    if (!canvas || !context) return null;
    context.imageSmoothingQuality = "high";
    context.drawImage(picture, 0, 0, w, h);
    const webp = await encoded(canvas, "image/webp");
    const made =
      webp?.type === "image/webp"
        ? webp
        : file.type === "image/jpeg"
          ? await encoded(canvas, "image/jpeg")
          : null;
    return made && made.size < file.size * 0.8 ? made : null;
  } catch {
    return null;
  } finally {
    picture.close();
  }
}

function canvasOf(width: number, height: number): OffscreenCanvas | HTMLCanvasElement | null {
  if (typeof OffscreenCanvas === "function") return new OffscreenCanvas(width, height);
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function encoded(canvas: OffscreenCanvas | HTMLCanvasElement, type: string): Promise<Blob | null> {
  if ("convertToBlob" in canvas) return canvas.convertToBlob({ type, quality: 0.8 });
  return new Promise((resolve) => canvas.toBlob(resolve, type, 0.8));
}
