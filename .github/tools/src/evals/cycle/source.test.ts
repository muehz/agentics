import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { canSymlink, createSandbox, type Sandbox } from "../compare/fixture.ts";
import { computeRootDigest } from "../digest/digest.ts";
import { skillTarget, type PacketTarget } from "../packet/target.ts";
import type { Config } from "./config.ts";
import { PreflightError } from "./preflight.ts";
import {
  refSource,
  refSourceWith,
  sourceFor,
  SymlinkError,
  worktreeProvenance,
  worktreeSource,
} from "./source.ts";

const windows = process.platform === "win32";
const base = mkdtempSync(
  path.join(realpathSync.native(tmpdir()), "agentics-source-test-"),
);
after(() =>
  rmSync(base, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  }),
);

const live = new AbortController().signal;

/**
 * Points the process temporary directory at a directory only this case uses,
 * so an export count cannot see another run's exports, and stops git's
 * repository discovery below the shared base.
 */
async function isolated<T>(
  run: (temp: string) => Promise<T>,
  temp = mkdtempSync(path.join(base, "temp-")),
): Promise<T> {
  const names = ["TMPDIR", "TMP", "TEMP", "GIT_CEILING_DIRECTORIES"];
  const saved = names.map((name) => [name, process.env[name]] as const);
  for (const name of names.slice(0, 3)) process.env[name] = temp;
  process.env.GIT_CEILING_DIRECTORIES = base;
  try {
    return await run(temp);
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

function exportsIn(directory: string): string[] {
  return readdirSync(directory).filter((name) =>
    name.startsWith("agentics-evals-ref-"),
  );
}

function git(root: string, args: string[], input?: string): string {
  return execFileSync(
    "git",
    [
      "-C",
      root,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}

function repo(files: Record<string, string | Uint8Array>): Sandbox {
  const sandbox = createSandbox();
  sandbox.initGit();
  for (const [rel, data] of Object.entries(files)) sandbox.write(rel, data);
  sandbox.commitAll("fixture", "2026-01-01T00:00:00Z");
  return sandbox;
}

/** Commits a tree that no checkout produced, so any entry name can be used. */
function commitTree(root: string, tree: string): string {
  return git(root, ["commit-tree", tree], "fixture\n");
}

/**
 * Commits each link through the index, so the commit holds mode 120000
 * whatever the host's core.symlinks says, and returns the commit id.
 */
function commitLinks(root: string, links: Record<string, string>): string {
  for (const [link, target] of Object.entries(links)) {
    const blob = git(root, ["hash-object", "-w", "--stdin"], target);
    git(root, [
      "update-index",
      "--add",
      "--cacheinfo",
      `120000,${blob},${link}`,
    ]);
  }
  return commitTree(root, git(root, ["write-tree"]));
}

function config(repoRoot: string, ref: string): Config {
  return {
    repoRoot,
    skill: "a",
    providers: [],
    outputDir: "",
    timeout: 1n,
    baseline: "",
    baselineSet: false,
    ref,
    outputDefaulted: false,
  };
}

async function refusal(run: Promise<unknown>): Promise<Error> {
  try {
    await run;
  } catch (error) {
    return error as Error;
  }
  throw new Error("the export was not refused");
}

test("selects the live checkout when no ref is given", async () => {
  const source = await sourceFor(live, config("some/checkout", ""));
  assert.equal(source.root, "some/checkout");
  assert.deepEqual(source.record, {
    kind: "worktree",
    commit: null,
    dirty: null,
  });
  await source.remove();
  assert.deepEqual(worktreeSource("other").record, source.record);
});

// oracle: TestCycleSourceRefExportsCommitBytes
test("exports the named commit's exact bytes, not the checkout", async () => {
  const bytes = Buffer.from([79, 108, 100, 13, 10, 255, 13, 10]);
  const sandbox = repo({
    "skills/a/SKILL.md": bytes,
    ".github/evals/skills/a.md": "bank\r\n",
  });
  try {
    const old = git(sandbox.root, ["rev-parse", "HEAD"]);
    sandbox.write("skills/a/SKILL.md", "new\n");
    sandbox.commitAll("later", "2026-01-02T00:00:00Z");
    sandbox.write("skills/a/SKILL.md", "dirty\n");
    await isolated(async (temp) => {
      const source = await sourceFor(live, config(sandbox.root, "HEAD~1"));
      try {
        assert.deepEqual(
          readFileSync(path.join(source.root, "skills", "a", "SKILL.md")),
          bytes,
        );
        assert.deepEqual(
          readFileSync(
            path.join(source.root, ".github", "evals", "skills", "a.md"),
          ),
          Buffer.from("bank\r\n"),
        );
        assert.deepEqual(source.record, {
          kind: "ref",
          ref: "HEAD~1",
          commit: old,
        });
        assert.equal("dirty" in source.record, false);
        assert.equal(realpathSync.native(source.root), source.root);
        assert.equal(path.dirname(source.root), temp);
        assert.deepEqual(exportsIn(temp), [path.basename(source.root)]);
      } finally {
        await source.remove();
      }
      assert.deepEqual(exportsIn(temp), []);
      await source.remove();
    });
  } finally {
    sandbox.dispose();
  }
});

// oracle: TestCycleSourceRefRefusals (unknown ref)
test("negative: a ref that names no commit is refused", async () => {
  const sandbox = repo({ "a.md": "a\n" });
  try {
    await isolated(async (temp) => {
      const error = await refusal(refSource(live, sandbox.root, "nope"));
      assert.ok(error instanceof PreflightError);
      assert.equal(
        error.message,
        `unknown ref "nope": not a commit in ${sandbox.root}`,
      );
      assert.deepEqual(exportsIn(temp), []);
    });
  } finally {
    sandbox.dispose();
  }
});

test("negative: a commit whose tree cannot be loaded names the commit and leaves no export", async () => {
  const sandbox = repo({ "a.md": "a\n" });
  try {
    const commit = git(sandbox.root, ["rev-parse", "HEAD"]);
    const tree = git(sandbox.root, ["rev-parse", "HEAD^{tree}"]);
    rmSync(
      path.join(
        sandbox.root,
        ".git",
        "objects",
        tree.slice(0, 2),
        tree.slice(2),
      ),
    );
    await isolated(async (temp) => {
      const error = await refusal(refSource(live, sandbox.root, commit));
      assert.ok(error instanceof PreflightError);
      const prefix = `export ${commit}: `;
      assert.equal(error.message.slice(0, prefix.length), prefix);
      assert.ok(error.message.length > prefix.length, error.message);
      assert.deepEqual(exportsIn(temp), []);
    });
  } finally {
    sandbox.dispose();
  }
});

// oracle: TestCycleSourceRefRefusals (not a repo)
test("negative: a directory outside any repository is refused", async () => {
  await isolated(async (temp) => {
    const plain = mkdtempSync(path.join(base, "plain-"));
    const error = await refusal(refSource(live, plain, "HEAD"));
    assert.ok(error instanceof PreflightError);
    const prefix = `--ref needs a git checkout: ${plain}: `;
    assert.equal(error.message.slice(0, prefix.length), prefix);
    assert.ok(error.message.length > prefix.length, error.message);
    assert.doesNotMatch(error.message, /exit status/);
    assert.deepEqual(exportsIn(temp), []);
  });
});

// oracle: TestCycleSourceRefRefusals (subdirectory)
test("negative: a repository subdirectory is refused as the root", async () => {
  const sandbox = repo({ "sub/a.md": "a\n" });
  try {
    await isolated(async (temp) => {
      const sub = path.join(sandbox.root, "sub");
      const error = await refusal(refSource(live, sub, "HEAD"));
      assert.ok(error instanceof PreflightError);
      assert.equal(
        error.message,
        `--ref needs --repo at the repository's top level: ${sub}`,
      );
      assert.deepEqual(exportsIn(temp), []);
    });
  } finally {
    sandbox.dispose();
  }
});

// oracle: TestCycleSourceRefRefusals (git missing)
test("negative: git missing from PATH is refused before any git call", async () => {
  const sandbox = repo({ "a.md": "a\n" });
  const saved = process.env.PATH;
  try {
    await isolated(async (temp) => {
      process.env.PATH = mkdtempSync(path.join(base, "empty-"));
      const error = await refusal(refSource(live, sandbox.root, "HEAD"));
      assert.ok(error instanceof PreflightError);
      assert.match(error.message, /^--ref needs git on PATH: exec: "git": /);
      assert.deepEqual(exportsIn(temp), []);
    });
  } finally {
    process.env.PATH = saved;
    sandbox.dispose();
  }
});

test("negative: an aborted signal refuses the export before git runs", async () => {
  const sandbox = repo({ "a.md": "a\n" });
  try {
    await isolated(async (temp) => {
      const error = await refusal(
        sourceFor(AbortSignal.abort(), config(sandbox.root, "HEAD")),
      );
      assert.ok(error instanceof PreflightError);
      assert.equal(
        error.message,
        `--ref needs a git checkout: ${sandbox.root}: context canceled`,
      );
      assert.deepEqual(exportsIn(temp), []);
    });
  } finally {
    sandbox.dispose();
  }
});

// `..\..\x` would land in the export's grandparent on Windows. `a:b` and
// `con.md` are names only Windows refuses, and `a?.md` is one only the
// portable rule refuses, so the refusal cannot depend on the host.
for (const name of ["..\\..\\x", "a:b", "con.md", "a?.md"]) {
  // oracle: TestCycleSourceRefRefusesNonPortableNames (each name)
  test(`negative: the non-portable entry name ${name} is refused`, async () => {
    const sandbox = repo({});
    try {
      const blob = git(
        sandbox.root,
        ["hash-object", "-w", "--stdin"],
        "escaped\n",
      );
      const commit = commitTree(
        sandbox.root,
        git(
          sandbox.root,
          ["mktree"],
          `100644 blob ${blob}\ta.md\n100644 blob ${blob}\t${name}\n`,
        ),
      );
      await isolated(async (temp) => {
        const error = await refusal(refSource(live, sandbox.root, commit));
        assert.ok(error instanceof PreflightError);
        assert.equal(
          error.message,
          `--ref supports portable paths only: ${name}`,
        );
        for (const directory of [temp, path.dirname(temp)])
          assert.equal(existsSync(path.join(directory, "x")), false);
        assert.deepEqual(exportsIn(temp), []);
      });
    } finally {
      sandbox.dispose();
    }
  });
}

test(
  "negative: a Windows device name the portable rule accepts is refused",
  {
    skip: windows
      ? false
      : "only Windows reserves this name; elsewhere it is an ordinary file",
  },
  async () => {
    const sandbox = repo({});
    try {
      const blob = git(sandbox.root, ["hash-object", "-w", "--stdin"], "x\n");
      const commit = commitTree(
        sandbox.root,
        git(sandbox.root, ["mktree"], `100644 blob ${blob}\tCOM¹\n`),
      );
      await isolated(async (temp) => {
        const error = await refusal(refSource(live, sandbox.root, commit));
        assert.ok(error instanceof PreflightError);
        assert.equal(error.message, "--ref supports portable paths only: COM¹");
        assert.deepEqual(exportsIn(temp), []);
      });
    } finally {
      sandbox.dispose();
    }
  },
);

// A case-insensitive host cannot check out both names, and writing them
// there would silently keep only the second; a case-sensitive host would
// export both. The refusal has to be the same on each.
for (const [label, tree, want] of [
  [
    "files",
    (root: string, blob: string) =>
      git(
        root,
        ["mktree"],
        `100644 blob ${blob}\tA.md\n100644 blob ${blob}\ta.md\n`,
      ),
    "--ref supports portable paths only: a.md and A.md differ only in case",
  ],
  [
    "directories",
    (root: string, blob: string) => {
      const sub = git(root, ["mktree"], `100644 blob ${blob}\tx.md\n`);
      return git(
        root,
        ["mktree"],
        `040000 tree ${sub}\tD\n040000 tree ${sub}\td\n`,
      );
    },
    "--ref supports portable paths only: d and D differ only in case",
  ],
] as const) {
  // oracle: TestCycleSourceRefRefusesCaseCollisions (files and directories)
  test(`negative: ${label} that differ only in case are refused`, async () => {
    const sandbox = repo({});
    try {
      const blob = git(
        sandbox.root,
        ["hash-object", "-w", "--stdin"],
        "content\n",
      );
      const commit = commitTree(sandbox.root, tree(sandbox.root, blob));
      await isolated(async (temp) => {
        const error = await refusal(refSource(live, sandbox.root, commit));
        assert.ok(error instanceof PreflightError);
        assert.equal(error.message, want);
        assert.deepEqual(exportsIn(temp), []);
      });
    } finally {
      sandbox.dispose();
    }
  });
}

// The injected failure stands in for a host without symlink privilege, so
// the refusal is proven on every host.
// oracle: TestCycleSourceRefRefusesUnrecreatableSymlink
test("negative: a symlink the host cannot recreate is a SymlinkError and leaves no export", async () => {
  const sandbox = repo({ "a.md": "a\n" });
  try {
    const commit = commitLinks(sandbox.root, { "docs/link.md": "../a.md" });
    const refused = new Error("symlink refused");
    const calls: { directory: string; target: string; name: string }[] = [];
    await isolated(async (temp) => {
      const error = await refusal(
        sourceFor(
          live,
          config(sandbox.root, commit),
          async (directory, target, name) => {
            assert.equal(realpathSync.native(directory), directory);
            assert.equal(
              readFileSync(path.join(directory, "a.md"), "utf8"),
              "a\n",
            );
            assert.ok(statSync(path.join(directory, "docs")).isDirectory());
            calls.push({ directory, target, name });
            throw refused;
          },
        ),
      );
      assert.ok(error instanceof SymlinkError);
      assert.equal(error instanceof PreflightError, false);
      assert.equal(error.cause, refused);
      assert.equal(
        error.message,
        "--ref cannot recreate symlink docs/link.md: symlink refused",
      );
      assert.equal(calls.length, 1);
      assert.equal(path.dirname(calls[0]!.directory), temp);
      assert.match(path.basename(calls[0]!.directory), /^agentics-evals-ref-/);
      assert.equal(calls[0]!.target, "../a.md");
      assert.equal(calls[0]!.name, path.join("docs", "link.md"));
      assert.deepEqual(exportsIn(temp), []);
    });
  } finally {
    sandbox.dispose();
  }
});

test("negative: the export stops at the first symlink the host refuses", async () => {
  const sandbox = repo({ "a.md": "a\n" });
  try {
    const commit = commitLinks(sandbox.root, { one: "a.md", two: "a.md" });
    const names: string[] = [];
    await isolated(async () => {
      const error = await refusal(
        refSourceWith(live, sandbox.root, commit, async (_, __, name) => {
          names.push(name);
          throw new Error(`refused ${name}`);
        }),
      );
      assert.equal(
        error.message,
        "--ref cannot recreate symlink one: refused one",
      );
      assert.deepEqual(names, ["one"]);
    });
  } finally {
    sandbox.dispose();
  }
});

const symlinks = canSymlink()
  ? false
  : "this host cannot create a symbolic link";

// oracle: TestCycleSourceRefRecreatesSymlinks
test(
  "recreates committed symlinks last, with their stored targets",
  { skip: symlinks },
  async () => {
    const sandbox = repo({ "a.md": "a\n", "z-dir/target.md": "directory\n" });
    try {
      // An escaping or absolute target is recreated as stored; the packet
      // builder that reads it is the one that refuses it. `a-chain` sorts
      // before the link it names, and that link before its directory.
      const links: Record<string, string> = {
        "docs/link.md": "../a.md",
        "docs/out.md": "../../outside.md",
        "absolute.md": path.join(sandbox.root, "a.md"),
        directory: "z-dir",
        "a-chain": "z-link",
        "z-link": "z-dir",
        dangling: "absent",
        "cycle-a": "cycle-z",
        "cycle-z": "cycle-a",
      };
      const commit = commitLinks(sandbox.root, links);
      await isolated(async (temp) => {
        const source = await refSource(live, sandbox.root, commit);
        try {
          for (const [link, target] of Object.entries(links))
            assert.equal(
              readlinkSync(path.join(source.root, link)),
              target.split("/").join(path.sep),
              link,
            );
          const read = (...parts: string[]) =>
            readFileSync(path.join(source.root, ...parts), "utf8");
          assert.equal(read("docs", "link.md"), "a\n");
          assert.equal(read("directory", "target.md"), "directory\n");
          assert.equal(read("a-chain", "target.md"), "directory\n");
          assert.deepEqual(readdirSync(path.join(source.root, "directory")), [
            "target.md",
          ]);
        } finally {
          await source.remove();
        }
        assert.deepEqual(exportsIn(temp), []);
      });
    } finally {
      sandbox.dispose();
    }
  },
);

/** Lists the links in `directory` as Windows reports their flavour. */
function linkFlavours(directory: string): Record<string, string> {
  const listing = execFileSync("cmd.exe", ["/d", "/c", "dir", "/AL"], {
    cwd: directory,
    encoding: "utf8",
  });
  return Object.fromEntries(
    Array.from(listing.matchAll(/<(SYMLINKD?)>\s+(\S+) \[/g), (match) => [
      match[2]!,
      match[1]!,
    ]),
  );
}

// Node's own choice makes a directory link for the absolute and the escaping
// target, where Go makes a file link.
test(
  "negative: a Windows link is a directory link only for a directory inside the export",
  {
    skip: !windows
      ? "only Windows links have a file or directory flavour"
      : symlinks,
  },
  async () => {
    const outside = mkdtempSync(path.join(base, "outside-"));
    const sandbox = repo({ "a.md": "a\n", "z-dir/target.md": "directory\n" });
    try {
      const temp = mkdtempSync(path.join(base, "temp-"));
      const commit = commitLinks(sandbox.root, {
        "a-chain": "z-link",
        absolute: outside,
        directory: "z-dir",
        file: "a.md",
        // Rooted, though the export holds a directory of that name.
        rooted: "/z-dir",
        "docs/escaping": path.relative(
          path.join(temp, "export", "docs"),
          outside,
        ),
        "docs/inside": "../z-dir",
        "docs/later": "../z-link/../z-dir",
        "docs/through": "../directory/../z-dir",
        "docs/via": "../directory",
        "z-link": "z-dir",
      });
      await isolated(async () => {
        const source = await refSource(live, sandbox.root, commit);
        try {
          assert.deepEqual(linkFlavours(source.root), {
            // Created before the link it names exists.
            "a-chain": "SYMLINK",
            absolute: "SYMLINK",
            directory: "SYMLINKD",
            file: "SYMLINK",
            rooted: "SYMLINK",
            "z-link": "SYMLINKD",
          });
          assert.deepEqual(linkFlavours(path.join(source.root, "docs")), {
            escaping: "SYMLINK",
            inside: "SYMLINKD",
            // `..` cancels the link that does not exist yet.
            later: "SYMLINKD",
            through: "SYMLINKD",
            via: "SYMLINKD",
          });
        } finally {
          await source.remove();
        }
      }, temp);
    } finally {
      sandbox.dispose();
    }
  },
);

// Go collapses `..` before anything is opened, so a target that climbs above
// the export is refused even where the rest of it names a directory there,
// and a resolution follows at most eight links. The chain and cycle links sort
// before `docs`, so they exist when the `docs` links are created.
test(
  "negative: a Windows link that climbs above the export or follows more than eight links is a file link",
  {
    skip: !windows
      ? "only Windows links have a file or directory flavour"
      : symlinks,
    timeout: 120_000,
  },
  async () => {
    const sandbox = repo({ "a.md": "a\n", "z-dir/target.md": "directory\n" });
    try {
      const chain = (prefix: string, length: number) =>
        Object.fromEntries(
          Array.from({ length }, (_, i) => [
            `${prefix}${i + 1}`,
            i + 1 === length ? "z-dir" : `${prefix}${i + 2}`,
          ]),
        );
      const commit = commitLinks(sandbox.root, {
        ...chain("b", 8),
        ...chain("c", 9),
        "cycle-a": "cycle-z",
        "cycle-z": "cycle-a",
        "docs/climb": "../../z-dir",
        "docs/eight": "../b1",
        "docs/nine": "../c1",
        "docs/loop": "../cycle-a",
      });
      await isolated(async () => {
        const source = await refSource(live, sandbox.root, commit);
        try {
          assert.deepEqual(linkFlavours(path.join(source.root, "docs")), {
            climb: "SYMLINK",
            eight: "SYMLINKD",
            loop: "SYMLINK",
            nine: "SYMLINK",
          });
        } finally {
          await source.remove();
        }
      });
    } finally {
      sandbox.dispose();
    }
  },
);

test(
  "removing an export leaves a directory its links name outside it in place",
  { skip: symlinks },
  async () => {
    const outside = mkdtempSync(path.join(base, "outside-"));
    writeFileSync(path.join(outside, "kept.md"), "kept\n");
    const sandbox = repo({ "a.md": "a\n" });
    try {
      // Every export sits one level below the temporary directory, so the
      // relative target is the same whatever name the export gets.
      const temp = mkdtempSync(path.join(base, "temp-"));
      const commit = commitLinks(sandbox.root, {
        out: outside,
        "docs/up": path.relative(path.join(temp, "export", "docs"), outside),
      });
      await isolated(async () => {
        const source = await refSource(live, sandbox.root, commit);
        assert.ok(lstatSync(path.join(source.root, "out")).isSymbolicLink());
        assert.ok(
          lstatSync(path.join(source.root, "docs", "up")).isSymbolicLink(),
        );
        await source.remove();
        assert.deepEqual(exportsIn(temp), []);
        assert.equal(
          readFileSync(path.join(outside, "kept.md"), "utf8"),
          "kept\n",
        );
      }, temp);
    } finally {
      sandbox.dispose();
    }
  },
);

// macOS keeps its temporary directory under a symlinked /var, and
// configuration packets refuse a root under a symlinked ancestor.
// oracle: TestCycleSourceRefResolvesSymlinkedTemp
test(
  "resolves an export root reached through a symlinked temporary directory",
  { skip: symlinks },
  async () => {
    const sandbox = repo({ "a.md": "a\n" });
    try {
      const real = mkdtempSync(path.join(base, "real-"));
      const link = path.join(base, `link-${path.basename(real)}`);
      symlinkSync(real, link, "dir");
      await isolated(async () => {
        const source = await refSource(live, sandbox.root, "HEAD");
        try {
          assert.equal(path.dirname(source.root), real);
          assert.equal(realpathSync.native(source.root), source.root);
        } finally {
          await source.remove();
        }
        assert.deepEqual(exportsIn(real), []);
      }, link);
    } finally {
      sandbox.dispose();
    }
  },
);

test(
  "writes directories 0755 and files 0644, dropping the executable bit",
  { skip: windows ? "Windows has no permission bits to compare" : false },
  async () => {
    const sandbox = repo({ "docs/a.md": "a\n" });
    try {
      const blob = git(sandbox.root, ["hash-object", "-w", "--stdin"], "#!\n");
      git(sandbox.root, [
        "update-index",
        "--add",
        "--cacheinfo",
        `100755,${blob},docs/run.sh`,
      ]);
      const commit = commitTree(
        sandbox.root,
        git(sandbox.root, ["write-tree"]),
      );
      await isolated(async () => {
        const source = await refSource(live, sandbox.root, commit);
        try {
          const mode = (...parts: string[]) =>
            statSync(path.join(source.root, ...parts)).mode & 0o777;
          const mask = process.umask();
          assert.equal(mode("docs"), 0o755 & ~mask);
          assert.equal(mode("docs", "a.md"), 0o644 & ~mask);
          assert.equal(mode("docs", "run.sh"), 0o644 & ~mask);
        } finally {
          await source.remove();
        }
      });
    } finally {
      sandbox.dispose();
    }
  },
);

/** Records provenance against the working tree's digest, as a cycle does. */
function provenance(root: string, subject: PacketTarget = skillTarget("a")) {
  return worktreeProvenance(
    live,
    root,
    subject,
    computeRootDigest(root, subject.name),
  );
}

test("worktree provenance follows HEAD's owned guidance and ignores linked foreign files", () => {
  const ownedGuide = "skills/a/docs/guide.md";
  const ownedTemplate = "skills/a/templates/template.txt";
  const foreignGuide = "skills/b/references/guide.md";
  const s = repo({
    "skills/a/SKILL.md":
      "[owned](docs/guide.md) [foreign](../b/references/guide.md)\n",
    ".github/evals/skills/a.md": "bank\n",
    [ownedGuide]: "[template](../templates/template.txt)\n",
    [ownedTemplate]: "template\n",
    [foreignGuide]: "[template](../../../template.txt)\n",
    "template.txt": "external\n",
  });
  try {
    s.write("skills/b/references/other.md", "untracked\n");
    s.write(foreignGuide, "edited foreign\n");
    s.write("template.txt", "edited external\n");
    assert.equal(provenance(s.root).dirty, false);
    s.remove(foreignGuide);
    assert.equal(provenance(s.root).dirty, false);
    s.write(ownedTemplate, "edited\n");
    assert.equal(provenance(s.root).dirty, true);
    s.write(ownedTemplate, "template\n");
    s.remove(ownedGuide);
    assert.equal(provenance(s.root).dirty, true);
  } finally {
    s.dispose();
  }
});

test("only an unavailable owned selected blob makes HEAD provenance unknown", () => {
  const s = repo({
    "skills/a/SKILL.md":
      "[template](templates/template.txt) [other](../b/SKILL.md)\n",
    ".github/evals/skills/a.md": "bank\n",
    "skills/a/templates/template.txt": "selected\n",
    "skills/b/SKILL.md": "foreign\n",
  });
  try {
    const head = git(s.root, ["rev-parse", "HEAD"]);
    const id = (rel: string) => git(s.root, ["rev-parse", "HEAD:" + rel]);
    const selected = id("skills/a/templates/template.txt");
    const other = id("skills/b/SKILL.md");
    assert.notEqual(selected, other);
    const removeBlob = (oid: string) =>
      rmSync(
        path.join(s.root, ".git", "objects", oid.slice(0, 2), oid.slice(2)),
      );
    removeBlob(other);
    assert.deepEqual(provenance(s.root), {
      kind: "worktree",
      commit: head,
      dirty: false,
    });
    removeBlob(selected);
    assert.deepEqual(provenance(s.root), {
      kind: "worktree",
      commit: head,
      dirty: null,
    });
  } finally {
    s.dispose();
  }
});

// oracle: TestCycleSourceWorktreeState
test("records HEAD and whether the digest inputs differ from it", async () => {
  const sandbox = repo({
    "skills/a/SKILL.md": "a\n",
    ".github/evals/skills/a.md": "bank\n",
    "evals/fixtures/a/sub/a.txt": "Fixture\n",
    "README.md": "r\n",
  });
  try {
    const head = git(sandbox.root, ["rev-parse", "HEAD"]);
    const record = (dirty: boolean) => ({
      kind: "worktree",
      commit: head,
      dirty,
    });
    await isolated(async () => {
      assert.deepEqual(provenance(sandbox.root), record(false));
      sandbox.write("README.md", "elsewhere\n");
      sandbox.write("evals/fixtures/other/a.txt", "Unrelated\n");
      assert.deepEqual(provenance(sandbox.root), record(false));
      sandbox.write("skills/a/SKILL.md", "modified\n");
      assert.deepEqual(provenance(sandbox.root), record(true));
      sandbox.write("skills/a/SKILL.md", "a\n");
      sandbox.write("skills/a/references/new.md", "untracked\n");
      assert.deepEqual(provenance(sandbox.root), record(true));
      sandbox.remove("skills/a/references");
      assert.deepEqual(provenance(sandbox.root), record(false));
      // The engine ships its own fixtures, so the checkout's are not digest input.
      sandbox.write("evals/fixtures/a/sub/a.txt", "Changed\n");
      assert.deepEqual(provenance(sandbox.root), record(false));
    });
  } finally {
    sandbox.dispose();
  }
});

// The digest at HEAD fails for want of the bank, which reads as dirty, not
// as unknown.
// oracle: TestCycleSourceWorktreeStateInputAbsentAtHead
test("an input absent at HEAD is dirty", async () => {
  const sandbox = repo({ "skills/a/SKILL.md": "a\n" });
  try {
    const head = git(sandbox.root, ["rev-parse", "HEAD"]);
    sandbox.write(".github/evals/skills/a.md", "bank\n");
    await isolated(async () => {
      assert.deepEqual(provenance(sandbox.root), {
        kind: "worktree",
        commit: head,
        dirty: true,
      });
    });
  } finally {
    sandbox.dispose();
  }
});

test("negative: a subject kind without a digest is dirty", async () => {
  const sandbox = repo({
    "skills/a/SKILL.md": "a\n",
    ".github/evals/skills/a.md": "bank\n",
  });
  try {
    await isolated(async () => {
      assert.equal(provenance(sandbox.root).dirty, false);
      assert.equal(
        provenance(sandbox.root, { ...skillTarget("a"), kind: "agent" }).dirty,
        true,
      );
    });
  } finally {
    sandbox.dispose();
  }
});

// oracle: TestCycleSourceWorktreeState (non-git root)
test("outside a repository and before the first commit, commit and dirty are null", async () => {
  const empty = createSandbox();
  try {
    empty.initGit();
    const plain = mkdtempSync(path.join(base, "plain-"));
    for (const root of [plain, empty.root]) {
      mkdirSync(path.join(root, "skills", "a"), { recursive: true });
      mkdirSync(path.join(root, ".github", "evals", "skills"), {
        recursive: true,
      });
      writeFileSync(path.join(root, "skills", "a", "SKILL.md"), "a\n");
      writeFileSync(
        path.join(root, ".github", "evals", "skills", "a.md"),
        "bank\n",
      );
    }
    await isolated(async () => {
      for (const root of [plain, empty.root]) {
        const record = provenance(root);
        assert.deepEqual(Object.keys(record).sort(), [
          "commit",
          "dirty",
          "kind",
        ]);
        assert.deepEqual(record, {
          kind: "worktree",
          commit: null,
          dirty: null,
        });
      }
    });
  } finally {
    empty.dispose();
  }
});

test("a HEAD whose tree cannot be read records the commit and a null dirty", async () => {
  const sandbox = repo({
    "skills/a/SKILL.md": "a\n",
    ".github/evals/skills/a.md": "bank\n",
  });
  try {
    const head = git(sandbox.root, ["rev-parse", "HEAD"]);
    const tree = git(sandbox.root, ["rev-parse", "HEAD^{tree}"]);
    const digest = computeRootDigest(sandbox.root, "a");
    rmSync(
      path.join(
        sandbox.root,
        ".git",
        "objects",
        tree.slice(0, 2),
        tree.slice(2),
      ),
    );
    await isolated(async () => {
      for (const kind of ["skill", "agent"])
        assert.deepEqual(
          worktreeProvenance(
            live,
            sandbox.root,
            { ...skillTarget("a"), kind },
            digest,
          ),
          { kind: "worktree", commit: head, dirty: null },
        );
    });
  } finally {
    sandbox.dispose();
  }
});

test("negative: an aborted signal stops provenance before each git call", async () => {
  const sandbox = repo({
    "skills/a/SKILL.md": "a\n",
    ".github/evals/skills/a.md": "bank\n",
  });
  try {
    const head = git(sandbox.root, ["rev-parse", "HEAD"]);
    const digest = computeRootDigest(sandbox.root, "a");
    await isolated(async () => {
      assert.deepEqual(
        worktreeProvenance(
          AbortSignal.abort(),
          sandbox.root,
          skillTarget("a"),
          digest,
        ),
        { kind: "worktree", commit: null, dirty: null },
      );
      // The git calls are synchronous, so only a signal that changes between
      // two reads can abort after the first call.
      let reads = 0;
      const later = {
        get aborted() {
          return reads++ > 0;
        },
      } as AbortSignal;
      assert.deepEqual(
        worktreeProvenance(later, sandbox.root, skillTarget("a"), digest),
        { kind: "worktree", commit: head, dirty: null },
      );
      assert.equal(reads, 2);
    });
  } finally {
    sandbox.dispose();
  }
});
