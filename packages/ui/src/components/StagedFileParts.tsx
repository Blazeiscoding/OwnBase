import { useEffect, useSyncExternalStore } from "react";
import { fileRefusal, type ApiError } from "@ownbase/client-core";
import { earlyUploadsOf } from "@ownbase/client-core/earlyUploads";
import { endpoints, type ID } from "@ownbase/protocol";
import { useClient } from "../context.js";
import { DescribePicture } from "./PictureDescriptionDialog.js";

/**
 * What a file waiting to be sent does besides showing itself: it is uploaded
 * from now on, so its message has less to wait for, and says at once when the
 * workspace will not take it. A picture can be described.
 */
export function StagedFileParts({
  file,
  channelId,
  onReplace,
}: {
  file: File;
  /** Where the file was attached, which is where it is uploaded to. */
  channelId: ID;
  onReplace: (described: File) => void;
}) {
  const uploads = earlyUploadsOf(useClient());
  // Its end is the composer's to say: a box showing another conversation has not let go of it.
  useEffect(() => uploads.attach(channelId, file), [uploads, channelId, file]);
  const refusal = useSyncExternalStore(uploads.subscribe, () => uploads.refusalOf(file));
  return (
    <>
      {refusal && (
        <span role="alert" className="max-w-[240px] text-xs leading-snug text-alert">
          {refusalText(refusal)}
        </span>
      )}
      {file.type.startsWith("image/") && <DescribePicture file={file} onReplace={onReplace} />}
    </>
  );
}

function refusalText(error: ApiError): string {
  if (error.code === "upload_timeout")
    return `Not uploaded. It took longer than ${endpoints.uploadFile.timeoutMs / 60_000} minutes, which is the limit.`;
  const ask =
    error.code === "storage_quota_exceeded" ? " Ask whoever hosts it to free some space." : "";
  return `Not uploaded. ${fileRefusal(error) ?? "The workspace refused this file."}${ask}`;
}
