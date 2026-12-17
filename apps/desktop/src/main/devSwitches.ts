/**
 * What environment variables may switch on while OwnBase is developed and
 * tested. One can be set for good on somebody's computer, so an installed
 * app does not take its page, or its microphone, from them.
 */
export function devSwitches(
  env: NodeJS.ProcessEnv,
  app: { packaged: boolean; release: boolean },
): {
  /** The dev server's page, which is trusted as the app's own. */
  rendererUrl: string | null;
  /** Chromium's fake microphone and camera, and its debugging port. */
  fakeMedia: boolean;
} {
  const rendererUrl = (!app.packaged && env.ELECTRON_RENDERER_URL) || null;
  return {
    rendererUrl,
    // A packaged copy that is not a release keeps these, for testing.
    fakeMedia:
      !app.release &&
      (rendererUrl !== null || env.OWNBASE_TEST === "1") &&
      env.OWNBASE_TEST_MEDIA === "1",
  };
}
