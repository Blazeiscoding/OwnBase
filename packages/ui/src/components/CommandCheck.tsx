/**
 * What a command says it will do before it does it (/remind), above the
 * composer, with the choice to go ahead or keep editing. It comes with the
 * app's own commands, so it is here whenever one asks.
 */
export function CommandCheck({
  name,
  said,
  onGo,
  onKeepEditing,
}: {
  name: string;
  said: string;
  onGo: () => void;
  onKeepEditing: () => void;
}) {
  return (
    <div
      role="group"
      aria-label={`Check /${name}`}
      className="mb-2 space-y-2 rounded-lg border border-edge p-3 text-sm text-ink-dim"
    >
      <p>{said}</p>
      <div className="flex gap-2">
        <button
          className="btn-shape h-8 bg-copper px-3 text-[13px] font-semibold text-ground hover:bg-copper-deep"
          onClick={onGo}
        >
          Schedule
        </button>
        <button
          className="btn-shape h-8 border border-edge px-3 text-[13px] hover:text-ink"
          onClick={onKeepEditing}
        >
          Keep editing
        </button>
      </div>
    </div>
  );
}
