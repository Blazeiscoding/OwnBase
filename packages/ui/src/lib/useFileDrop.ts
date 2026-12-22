import { useEffect, useRef, useState, type RefObject } from "react";

/**
 * Files dropped anywhere on the conversation, or on the thread, that holds
 * `inside`, not only on the box itself. While files are dragged over it,
 * `dragging` is true and `dropArea` is where they would land.
 */
export function useFileDrop(
  inside: RefObject<HTMLElement | null>,
  onFiles: (files: FileList) => void,
) {
  const [dragging, setDragging] = useState(false);
  const [dropArea, setDropArea] = useState<DOMRect | null>(null);
  const latest = useRef(onFiles);
  latest.current = onFiles;
  useEffect(() => {
    const own = inside.current;
    if (!own) return;
    const zone = own.closest<HTMLElement>("main, aside") ?? own;
    let depth = 0;
    const carriesFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
    const end = () => {
      depth = 0;
      setDragging(false);
      setDropArea(null);
    };
    const enter = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      depth++;
      setDragging(true);
      setDropArea(zone.getBoundingClientRect());
    };
    const over = (e: DragEvent) => {
      if (carriesFiles(e)) e.preventDefault();
    };
    // Nested elements fire leave events; only the outermost one ends the drag.
    const leave = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) end();
    };
    const drop = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      end();
      latest.current(e.dataTransfer!.files);
    };
    zone.addEventListener("dragenter", enter);
    zone.addEventListener("dragover", over);
    zone.addEventListener("dragleave", leave);
    zone.addEventListener("drop", drop);
    return () => {
      zone.removeEventListener("dragenter", enter);
      zone.removeEventListener("dragover", over);
      zone.removeEventListener("dragleave", leave);
      zone.removeEventListener("drop", drop);
    };
  }, [inside]);
  return { dragging, dropArea };
}
