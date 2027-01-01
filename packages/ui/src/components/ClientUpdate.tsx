import { useLayoutEffect, useState } from "react";
import { useWorkspace } from "../context.js";
import { reloadKeepingWork, useNewerClientServed } from "../lib/clientUpdate.js";
import { Banner, BannerAction } from "./Banner.js";

/**
 * Says, in the banner place, that the workspace was updated since this tab
 * opened, and offers a reload that saves drafts first. It never reloads by
 * itself, since someone may be typing. Later puts it away until the server
 * is updated again.
 */
export function ClientUpdateBanner({
  onShowing,
}: {
  /** Told whether it is on show, so what comes after it in the banner place waits. */
  onShowing?: (showing: boolean) => void;
}) {
  const served = useWorkspace((s) => s.servedWebBuild);
  const newer = useNewerClientServed();
  const [putAway, setPutAway] = useState<string | null>(null);
  const showing = newer && putAway !== served;
  useLayoutEffect(() => onShowing?.(showing), [onShowing, showing]);
  useLayoutEffect(() => () => onShowing?.(false), [onShowing]);
  if (!showing) return null;
  return (
    <Banner
      tone="status"
      actions={
        <>
          <BannerAction onClick={() => void reloadKeepingWork()}>Reload</BannerAction>
          <BannerAction onClick={() => setPutAway(served)}>Later</BannerAction>
        </>
      }
    >
      OwnBase was updated. Reload to get the new version.
    </Banner>
  );
}
