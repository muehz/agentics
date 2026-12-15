import type { ManagedExit, ManagedSpec, ManagedStdio } from "./types.ts";
import {
  classifyDarwinGroupSignal,
  type DarwinPsDeps,
} from "./darwin-zombies.ts";
import { readFileSync } from "node:fs";
import { PosixProcessIdentityError, type PosixNative } from "./posix-errors.ts";

export interface DarwinEvent {
  ident: number;
  filter: number;
  flags: number;
  fflags: number;
  data: number;
}

/** Injected libc boundary; native children must never be registered with libuv. */
export interface DarwinProcessOps {
  kqueue(): number;
  cloexec(fd: number): void;
  close(fd: number): void;
  spawn(
    spec: ManagedSpec,
    stdio: ManagedStdio,
  ): {
    pid: number;
    setupErrors: Error[];
    readFds?: Partial<Record<"stdout" | "stderr", number>>;
  };
  register(fd: number, event: DarwinEvent): number;
  poll(fd: number): DarwinEvent[];
  waitid(
    pid: number,
    options: number,
  ): { pid: number; code: number; status: number };
  waitpid(pid: number): ManagedExit | undefined;
  killGroup(pid: number): void;
}

const c: Record<string, number> = JSON.parse(
  readFileSync(new URL("./vectors/darwin-x64.json", import.meta.url), "utf8"),
).constants;
const signals = [
  "",
  "SIGHUP",
  "SIGINT",
  "SIGQUIT",
  "SIGILL",
  "SIGTRAP",
  "SIGABRT",
  "SIGEMT",
  "SIGFPE",
  "SIGKILL",
  "SIGBUS",
  "SIGSEGV",
  "SIGSYS",
  "SIGPIPE",
  "SIGALRM",
  "SIGTERM",
  "SIGURG",
  "SIGSTOP",
  "SIGTSTP",
  "SIGCONT",
  "SIGCHLD",
  "SIGTTIN",
  "SIGTTOU",
  "SIGIO",
  "SIGXCPU",
  "SIGXFSZ",
  "SIGVTALRM",
  "SIGPROF",
  "SIGWINCH",
  "SIGINFO",
  "SIGUSR1",
  "SIGUSR2",
];

/** Decode Darwin signal numbers independently of the host running fake tests. */
export function darwinSignal(status: number): NodeJS.Signals {
  const name = Number.isInteger(status) ? signals[status] : undefined;
  if (!name) throw new Error(`unqualified Darwin exit signal ${status}`);
  return name as NodeJS.Signals;
}

/** Retains exact-child ownership from kqueue creation through the final reap. */
export function createDarwinNative(
  ops: DarwinProcessOps,
  ps?: DarwinPsDeps,
): PosixNative {
  const children = new Map<
    number,
    {
      fd: number;
      closed: boolean;
      hint: boolean;
      phase: "owned" | "lost" | "reaped";
      signaled: boolean;
      registrationError?: Error;
    }
  >();
  const number = (name: string) => c[name]!;
  const hasErrno = (error: unknown, name: string) =>
    (error as { errno?: number } | null)?.errno === number(name);
  function owned(pid: number) {
    const child = children.get(pid);
    if (!child || child.phase !== "owned")
      throw new PosixProcessIdentityError(
        "Darwin child ownership is no longer retained",
      );
    return child;
  }
  function close(pid: number, child: ReturnType<typeof owned>) {
    if (child.closed) return;
    child.closed = true;
    children.delete(pid);
    ops.close(child.fd);
  }
  function lose(
    pid: number,
    child: ReturnType<typeof owned>,
    cause: unknown,
  ): never {
    child.phase = "lost";
    let failure = cause;
    try {
      close(pid, child);
    } catch (error) {
      failure = new AggregateError(
        [cause, error],
        "child identity lost; observer close failed",
      );
    }
    throw new PosixProcessIdentityError("Darwin exact-child identity lost", {
      cause: failure,
    });
  }
  return {
    aggregateCleanupFailures: true,
    interrupted: number("errnoInterrupted"),
    closeObserver(pid) {
      const child = children.get(pid);
      if (child) close(pid, child);
    },
    async classifyGroupSignal(error, pid, context) {
      if (!ps) return false;
      return classifyDarwinGroupSignal(
        error,
        pid,
        children.get(pid)?.phase === "owned",
        context,
        ps,
      );
    },
    spawnFiles(spec, stdio) {
      const fd = ops.kqueue();
      let started: ReturnType<DarwinProcessOps["spawn"]>;
      try {
        ops.cloexec(fd);
        started = ops.spawn(spec, stdio);
      } catch (error) {
        try {
          ops.close(fd);
        } catch (closeError) {
          throw new AggregateError(
            [error, closeError],
            "Darwin launch failed; observer close failed",
          );
        }
        throw error;
      }
      if (
        !Number.isInteger(started.pid) ||
        started.pid <= 0 ||
        started.pid > 0x7fffffff ||
        children.get(started.pid)?.phase === "owned"
      ) {
        ops.close(fd);
        throw new PosixProcessIdentityError(
          "Darwin spawn returned invalid child identity",
        );
      }
      const child = {
        fd,
        closed: false,
        hint: false,
        phase: "owned" as const,
        signaled: false,
      };
      children.set(started.pid, child);
      try {
        const n = ops.register(fd, {
          ident: started.pid,
          filter: number("eventProcessFilter"),
          flags:
            number("eventAdd") | number("eventEnable") | number("eventOneShot"),
          fflags: number("noteExit") | number("noteExitStatus"),
          data: 0,
        });
        if (n !== 0) throw new Error(`kqueue registration count=${n}`);
      } catch (error) {
        if (hasErrno(error, "errnoNoProcess")) child.hint = true;
        else {
          const failure =
            error instanceof Error ? error : new Error(String(error));
          children.get(started.pid)!.registrationError = failure;
          started.setupErrors.push(failure);
        }
      }
      return started;
    },
    observe(pid) {
      const child = owned(pid);
      try {
        if (child.registrationError) throw child.registrationError;
        if (!child.hint) {
          const events = ops.poll(child.fd);
          if (events.length === 0) return;
          const event = events[0]!;
          if ((event.flags & number("eventError")) !== 0)
            throw new Error(`kqueue event error: ${event.data}`);
          if (
            events.length !== 1 ||
            event.ident !== pid ||
            event.filter !== number("eventProcessFilter") ||
            (event.fflags & number("noteExit")) === 0
          )
            throw new Error("unexpected kqueue event");
          child.hint = true;
        }
        const info = ops.waitid(
          pid,
          number("waitExited") | number("waitNoHang") | number("waitNoWait"),
        );
        if (info.pid === 0) return;
        if (info.pid !== pid)
          lose(pid, child, new Error("waitid returned unexpected PID"));
        if (info.code === number("childExited")) {
          if (
            !Number.isInteger(info.status) ||
            info.status < 0 ||
            info.status > 255
          )
            throw new Error("invalid terminal exit status");
          return { exitCode: info.status, signal: null };
        }
        if (
          info.code === number("childKilled") ||
          info.code === number("childDumped")
        )
          return { exitCode: null, signal: darwinSignal(info.status) };
        throw new Error("waitid returned a nonterminal code");
      } catch (error) {
        if (hasErrno(error, "errnoInterrupted")) return;
        if (hasErrno(error, "errnoNoChild")) lose(pid, child, error);
        throw error;
      }
    },
    signalGroup(pid) {
      const child = owned(pid);
      child.signaled = true;
      try {
        ops.killGroup(pid);
      } catch (error) {
        if (!hasErrno(error, "errnoNoProcess")) throw error;
      }
    },
    reap(pid) {
      const child = owned(pid);
      if (!child.signaled)
        throw new Error("group cleanup must precede exact-child reap");
      try {
        const value = ops.waitpid(pid);
        if (!value) return;
        child.phase = "reaped";
        close(pid, child);
        return value;
      } catch (error) {
        if (hasErrno(error, "errnoInterrupted")) return;
        if (
          hasErrno(error, "errnoNoChild") ||
          error instanceof PosixProcessIdentityError
        )
          lose(pid, child, error);
        throw error;
      }
    },
  };
}
