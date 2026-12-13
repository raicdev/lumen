import { statSync } from "fs";
import { createConnection, createServer, type Server } from "net";
import { tmpdir, userInfo } from "os";
import { join, resolve } from "path";

/**
 * One Lumen per user. The OS starts a new process for every launch (and every
 * lumen:// URI it opens, the installer registers the scheme); like VS Code,
 * that process hands its URIs and folders (`Lumen <folder>`) to the running
 * instance over a local socket (a named pipe on Windows), which comes to the
 * front, and exits. A second app
 * would serve its page from another port, i.e. with other web storage, so its
 * settings would look reset.
 */

/** The socket of one user's instances (per app identifier). */
export function instanceSocketPath(identifier: string, user = safeUser()): string {
  const name = `${identifier}-${user}`.replace(/[^\w.-]/g, "_");
  return process.platform === "win32" ? `\\\\.\\pipe\\${name}` : join(tmpdir(), `${name}.sock`);
}

function safeUser(): string {
  try {
    return userInfo().username;
  } catch {
    return "user";
  }
}

/**
 * The folders among a launch's arguments, as absolute paths: `Lumen <folder>` opens that
 * folder, like `code <folder>`. Options, lumen:// URIs and paths that are not folders are not ours.
 */
export function launchFolders(args: string[], cwd = process.cwd()): string[] {
  const folders: string[] = [];
  for (const arg of args) {
    if (!arg || arg.startsWith("-") || arg.startsWith("lumen://")) continue;
    const folder = resolve(cwd, arg);
    try {
      if (statSync(folder).isDirectory() && !folders.includes(folder)) folders.push(folder);
    } catch {
      /* not a path that exists */
    }
  }
  return folders;
}

/** Send `uris` and `folders` to a running instance. Resolves false when none is listening. */
export function forwardToRunningInstance(path: string, uris: string[], folders: string[] = [], timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection(path);
    const done = (forwarded: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(forwarded);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    socket.once("error", () => done(false));
    socket.once("connect", () => socket.end(`${JSON.stringify({ uris, folders })}\n`, () => done(true)));
  });
}

/** Listen for later launches; `onLaunch` gets each launch's lumen:// URIs and folders (none of either for a plain launch). */
export function serveInstance(path: string, onLaunch: (uris: string[], folders: string[]) => void): Promise<Server | null> {
  return new Promise((resolve) => {
    const server = createServer((socket) => {
      let data = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        data += chunk;
        // A launch sends one small JSON line; anything bigger is not ours.
        if (data.length > 64 * 1024) socket.destroy();
      });
      socket.on("end", () => {
        try {
          const message = JSON.parse(data) as { uris?: unknown; folders?: unknown };
          const uris = Array.isArray(message.uris) ? message.uris.filter((uri): uri is string => typeof uri === "string" && uri.startsWith("lumen://")) : [];
          const folders = Array.isArray(message.folders)
            ? message.folders.filter((folder): folder is string => typeof folder === "string" && folder !== "")
            : [];
          onLaunch(uris, folders);
        } catch {
          /* not a launch message */
        }
      });
      socket.on("error", () => undefined);
    });
    server.once("error", () => resolve(null));
    server.listen(path, () => resolve(server));
  });
}
