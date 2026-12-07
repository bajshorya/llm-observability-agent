/**
 * Import first in a CLI. When the reader of stdout goes away (`pnpm detect |
 * head`), Node raises EPIPE on the next write and prints a stack trace. That is
 * the reader's choice, not a failure, so exit quietly. Any other stdout error
 * is still thrown.
 */
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
