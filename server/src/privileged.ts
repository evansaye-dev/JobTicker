
import { readdir, readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import {
definePrivilegedContracts,
definePrivilegedHandlers,
z,
} from "@hatch/space-sdk";

export const privileged = definePrivilegedContracts({
  readSourceFiles: {
    request: z.object({ spaceDir: z.string().min(1).max(1000) }),
    response: z.object({
      generatedAt: z.string(),
      files: z.array(z.object({ path: z.string(), content: z.string() })),
    }),
    capabilities: ["filesystem.read"],
    timeoutMs: 60000,
  },
});

// Text source extensions worth exporting. Anything else on disk
// (images, databases, build artifacts) is not source code.
const TEXT_FILE = /\.(ts|tsx|css|html|mjs|json|md|sql|toml)$/;

// Directories that are never source: build output, dependencies,
// audit captures, and generated contract plumbing.
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "dist-cvm",
  "audits",
  ".space-build",
  ".space-build-cvm",
  ".harness",
  ".generated",
]);

// Files never exported even though they match the text filter:
// the carrier snapshot itself, and lockfiles / local DB sidecars.
const SKIP_FILES = new Set(["bun.lock"]);

// Recursively collect project-relative POSIX paths under root/rel,
// in deterministic order: at each level, files and directories are
// sorted together by name, and a directory's contents come right
// after the directory position in that order — matching the
// historical bundle order (client files, then server, then
// drizzle, then root config files is imposed by the caller).
async function walk(root: string, rel: string): Promise<string[]> {
  const abs = rel === "" ? root : join(root, rel);
  const entries = await readdir(abs, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const out: string[] = [];
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const childRel = rel === "" ? e.name : `${rel}/${e.name}`;
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      out.push(...(await walk(root, childRel)));
    } else if (e.isFile()) {
      if (SKIP_FILES.has(e.name)) continue;
      if (!TEXT_FILE.test(e.name)) continue;
      out.push(childRel);
    }
  }
  return out;
}

export const privilegedHandlers = definePrivilegedHandlers(privileged, {
  async readSourceFiles(args) {
    const root = resolve(args.spaceDir);
    // Sanity anchor: the space root must actually look like this
    // project before anything is read from it.
    const marker = await readFile(join(root, "space.json"), "utf8").catch(() => "");
    if (!marker.includes('"job"')) {
      throw new Error("space directory does not look like the JobTicker project");
    }

    const clientFiles = await walk(root, "client");
    const serverFiles = await walk(root, "server");
    const drizzleFiles = await walk(root, "drizzle");
    const rootFiles = [
      "package.json",
      "space.json",
      "tsconfig.base.json",
      "bunfig.toml",
      "AGENTS.md",
      "README.md",
    ];

    const ordered = [...clientFiles, ...serverFiles, ...drizzleFiles];
    for (const rel of rootFiles) {
      const ok = await readFile(join(root, rel), "utf8")
        .then(() => true)
        .catch(() => false);
      if (ok) ordered.push(rel);
    }
    if (ordered.length < 20) {
      throw new Error("source walk found too few files to be the real project");
    }

    const files: Array<{ path: string; content: string }> = [];
    for (const rel of ordered) {
      const abs = join(root, rel);
      // Defense in depth: every path came from our own walk, but
      // never read anything that resolves outside the space root.
      if (!resolve(abs).startsWith(root + sep)) continue;
      const content = await readFile(abs, "utf8");
      files.push({ path: rel, content });
    }

    return {
      // The bundle is generated at the moment of this read, from
      // the files as they are on disk right now.
      generatedAt: new Date().toISOString().slice(0, 10),
      files,
    };
  },
});
