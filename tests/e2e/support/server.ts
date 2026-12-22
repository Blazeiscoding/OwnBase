import { expect } from "@playwright/test";
import { type ChildProcess } from "node:child_process";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { crc32, deflateSync } from "node:zlib";

/**
 * For a server a scenario starts and never reads from. A pipe nobody reads
 * fills up, and on Linux the server then stops at its next log line: the
 * Back and Forward scenario hung that way while its server was stopping.
 */
export const UNREAD = { windowsHide: true, stdio: "ignore" } as const;

/**
 * A PNG of truecolour `rows`, each starting with its filter byte, so the
 * server reads its dimensions as it would a photo's. `level` is zlib's.
 */
export function pngFromRows(width: number, height: number, rows: Buffer, level?: number): Buffer {
  const chunk = (type: string, body: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type), body]);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(typed) >>> 0);
    return Buffer.concat([length, typed, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolour
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows, level === undefined ? {} : { level })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A real PNG of the given size, so the server reads its dimensions as it would a photo's. */
export function solidPng(width: number, height: number): Buffer {
  const rows = Buffer.alloc((width * 3 + 1) * height, 0x5a);
  for (let y = 0; y < height; y++) rows[y * (width * 3 + 1)] = 0;
  return pngFromRows(width, height, rows);
}

/** A port nothing is listening on right now. */
export async function freePort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
  const { port } = probe.address() as AddressInfo;
  await new Promise((done) => probe.close(done));
  return port;
}

/** Waits until the server at `base` answers its health check. */
export async function untilHealthy(base: string) {
  await expect
    .poll(async () => {
      try {
        return (await fetch(base + "/api/health")).status;
      } catch {
        return 0;
      }
    })
    .toBe(200);
}

/** Stops a server started as a child process, and waits until it has gone. */
export async function stopServer(server: ChildProcess | undefined) {
  if (server && server.exitCode === null) {
    const exited = new Promise((done) => server.once("exit", done));
    server.kill();
    await exited;
  }
}
