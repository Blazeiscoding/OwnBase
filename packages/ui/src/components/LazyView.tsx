import {
  lazy,
  Suspense,
  useLayoutEffect,
  useReducer,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from "react";
import { reloadKeepingWork, useNewerClientServed } from "../lib/clientUpdate.js";
import { Dialog } from "./Dialog.js";
import { ErrorBoundary } from "./ErrorBoundary.js";

/** Panels and dialogs on screen, each drawn again as any view's code arrives. */
const waiting = new Set<() => void>();

/**
 * React's `lazy`, for a view inside LazyPanel or LazyDialog. By itself React
 * leaves a loading state up for 300 ms, however soon the code is here, unless
 * something draws again meanwhile. And React remembers a failed download for
 * good, so after one the next try at the view starts a new download: a panel
 * opened while the network was gone opens once it is back.
 */
export function lazyView<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
): ComponentType<ComponentProps<T>> {
  const attempt = () =>
    lazy(() => {
      const loading = load();
      // A step later than React hears of it, so that drawing again finds it.
      const heard = () => queueMicrotask(() => waiting.forEach((draw) => draw()));
      loading.then(heard, () => void (current = attempt()));
      return loading;
    });
  let current = attempt();
  return function LazyLoaded(props: ComponentProps<T>) {
    const View = current;
    return <View {...props} />;
  };
}

function useArrivals() {
  const [, draw] = useReducer((arrivals: number) => arrivals + 1, 0);
  useLayoutEffect(() => {
    waiting.add(draw);
    return () => void waiting.delete(draw);
  }, []);
}

/**
 * A panel whose code did not arrive. After the server was updated under this
 * tab its files are gone for good, so it offers the reload that brings the
 * new ones rather than trying again.
 */
function PanelFailed(props: { name: string; onClose: () => void; tryAgain: () => void }) {
  const updated = useNewerClientServed();
  return (
    <aside
      aria-label={`${props.name} unavailable`}
      className="w-[420px] max-w-full border-l border-edge p-5 text-sm"
    >
      <p role="alert">
        {updated
          ? `OwnBase was updated. Reload to open ${props.name.toLowerCase()}.`
          : `${props.name} could not load. Close it to keep chatting, or try again.`}
      </p>
      <div className="mt-3 flex flex-wrap gap-4 font-medium text-ink">
        {updated && <button onClick={() => void reloadKeepingWork()}>Reload</button>}
        <button onClick={props.onClose}>Close {props.name.toLowerCase()}</button>
        {!updated && <button onClick={props.tryAgain}>Try again</button>}
        {!updated && <button onClick={() => window.location.reload()}>Reload app</button>}
      </div>
    </aside>
  );
}

/** A dialog whose code did not arrive, with the same offer as a panel. */
function DialogFailed(props: { onClose: () => void; tryAgain: () => void }) {
  if (useNewerClientServed())
    return (
      <Dialog title="OwnBase was updated" onClose={props.onClose}>
        <p className="text-sm text-ink-dim">Reload to open this view.</p>
        <div className="mt-3 flex flex-wrap gap-4 text-sm font-medium text-ink">
          <button onClick={() => void reloadKeepingWork()}>Reload</button>
        </div>
      </Dialog>
    );
  return (
    <Dialog title="This view could not load" onClose={props.onClose}>
      <p className="text-sm text-ink-dim">Close this view to keep chatting, or try again.</p>
      <div className="mt-3 flex flex-wrap gap-4 text-sm font-medium text-ink">
        <button onClick={props.tryAgain}>Try again</button>
        <button onClick={() => window.location.reload()}>Reload app</button>
      </div>
    </Dialog>
  );
}

/**
 * A side panel loaded on first use: says so while it loads, and offers a way
 * out if it cannot, since a failed download must not take the workspace with it.
 */
export function LazyPanel(props: { name: string; onClose: () => void; children: ReactNode }) {
  useArrivals();
  const [tries, tryAgain] = useReducer((count: number) => count + 1, 0);
  return (
    <ErrorBoundary
      key={tries}
      fallback={<PanelFailed name={props.name} onClose={props.onClose} tryAgain={tryAgain} />}
    >
      <Suspense
        fallback={
          <aside
            role="status"
            className="w-[380px] max-w-full border-l border-edge p-5 text-sm text-ink-faint"
          >
            <span className="text-shimmer" data-text={`Loading ${props.name.toLowerCase()}…`}>
              Loading {props.name.toLowerCase()}…
            </span>
            <button
              className="ml-3 font-medium text-ink-dim hover:text-ink"
              onClick={props.onClose}
            >
              Close
            </button>
          </aside>
        }
      >
        {props.children}
      </Suspense>
    </ErrorBoundary>
  );
}

/**
 * A dialog loaded on first use, with the same promise as a panel. `placeholder`
 * stands in while it loads, for one that has more to do then than say so.
 */
export function LazyDialog(props: {
  loading: string;
  onClose: () => void;
  placeholder?: ReactNode;
  children: ReactNode;
}) {
  useArrivals();
  const [tries, tryAgain] = useReducer((count: number) => count + 1, 0);
  return (
    <ErrorBoundary
      key={tries}
      fallback={<DialogFailed onClose={props.onClose} tryAgain={tryAgain} />}
    >
      <Suspense
        fallback={
          props.placeholder ?? (
            <Dialog title={props.loading} onClose={props.onClose}>
              <p role="status" className="text-sm text-ink-faint">
                <span className="text-shimmer" data-text="Opening this view…">
                  Opening this view…
                </span>
              </p>
            </Dialog>
          )
        }
      >
        {props.children}
      </Suspense>
    </ErrorBoundary>
  );
}
