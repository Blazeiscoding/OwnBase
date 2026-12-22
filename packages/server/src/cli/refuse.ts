/**
 * Says what was wrong and stops, without a stack trace nobody asked for. A
 * `plain` message is printed as it is, without the blank lines and indent.
 */
export function refuse(message: string, { code = 1, plain = false } = {}): never {
  console.error(
    plain
      ? message
      : `
  ${message}
`,
  );
  process.exit(code);
}

/** The message of whatever was thrown. */
export const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));
