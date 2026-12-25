/**
 * What this computer's hosting is doing, for the line under the workspace's
 * name (UX-25), where it replaced a bar along the bottom of the window.
 */
export interface HostingLine {
  /** Hosting, starting, stopping, or what is wrong. */
  text: string;
  state: "live" | "busy" | "trouble";
  /** Something wrong that a screen reader says at once. */
  alert?: boolean;
  /** Opens Manage hosting, on Share on the internet when that is what was asked for. */
  onManage: (section?: "internet") => void;
}

/**
 * Manage hosting wherever this app can host, for the workspace menu and Ctrl+K.
 * The hosting line is there only while something is hosted; this is there
 * before anything is, so hosting is not found only from the join screen.
 */
export interface HostingEntry {
  /** A workspace is hosted here now, so the entry manages it rather than starting one. */
  running: boolean;
  open: (section?: "internet" | "backups") => void;
  /** The running workspace backs itself up (Automatic backups). */
  backsUp?: boolean;
}

/**
 * The hosting line: a dot for how it is going, what is happening, and Manage.
 * Manage stretches over the whole line, so any part of it opens Manage hosting;
 * the word alone was too small a target.
 */
export function HostingStatus(props: { hosting: HostingLine; className?: string }) {
  const { hosting } = props;
  return (
    <div
      className={`relative flex items-center gap-2 rounded-lg bg-ink/[0.04] px-2.5 py-1.5 text-[12px] transition-colors hover:bg-ink/[0.07] ${props.className ?? ""}`}
    >
      <span
        aria-hidden="true"
        className={`size-1.5 shrink-0 rounded-full ${
          hosting.state === "trouble"
            ? "bg-alert"
            : hosting.state === "live"
              ? "bg-online"
              : "animate-pulse bg-ink-faint"
        }`}
      />
      <span
        role={hosting.alert ? "alert" : "status"}
        className="min-w-0 flex-1 truncate text-ink-faint"
      >
        {hosting.text}
      </span>
      <button
        type="button"
        onClick={() => hosting.onManage()}
        aria-label="Manage hosting"
        // The button covers the line, so it carries the line's full text too.
        title={hosting.text}
        className="shrink-0 rounded-md px-1.5 py-0.5 font-medium text-ink before:absolute before:inset-0 before:rounded-lg before:content-['']"
      >
        Manage
      </button>
    </div>
  );
}
