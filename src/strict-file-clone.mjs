import os from "node:os";
import path from "node:path";
import { constants } from "node:fs";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);

// Node 22's bundled libuv lacks the Darwin clonefile backend. Calling Apple's
// clonefile directly also avoids cp -c's silent fallback to an ordinary copy.
const helperSource = fileURLToPath(new URL("./native/clonefile.c", import.meta.url));

export async function cloneFilesStrict(pairs) {
  if (pairs.length === 0) return;
  if (process.platform !== "darwin") {
    for (const { source, destination } of pairs) {
      await copyFile(source, destination, constants.COPYFILE_FICLONE_FORCE | constants.COPYFILE_EXCL);
    }
    return;
  }

  const temporary = await mkdtemp(path.join(os.tmpdir(), "rootbound-clonefile-"));
  const helper = path.join(temporary, "clonefile-helper");
  const manifest = path.join(temporary, "paths.bin");
  try {
    try {
      await exec("/usr/bin/xcrun", [
        "clang", "-O2", "-Wall", "-Wextra", "-Werror", helperSource, "-o", helper,
      ], { timeout: 60_000, maxBuffer: 128 * 1024 });
    } catch (cause) {
      throw new Error("Cannot build the native macOS clonefile helper. Install or select Xcode Command Line Tools; no files were physically copied.", { cause });
    }

    // NUL delimiters preserve spaces, quotes, and newlines in filenames. The
    // helper is launched once per batch, not once per tracked file.
    const chunks = [];
    for (const { source, destination } of pairs) {
      for (const value of [source, destination]) {
        if (typeof value !== "string" || !path.isAbsolute(value) || value.includes("\0")) {
          throw new Error("Clone paths must be absolute and contain no NUL");
        }
        chunks.push(Buffer.from(value + "\0", "utf8"));
      }
    }
    await writeFile(manifest, Buffer.concat(chunks), { flag: "wx", mode: 0o600 });
    try {
      await exec(helper, [manifest], { timeout: 120_000, maxBuffer: 128 * 1024 });
    } catch (cause) {
      const error = new Error(
        "Strict macOS CoW clone failed. Use the same clone-capable volume or explicitly choose sparse/full. No physical-copy fallback was used. " +
          (cause.stderr?.trim() || cause.message),
        { cause },
      );
      error.code = "WORKSPACE_CLONE_FAILED";
      throw error;
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
