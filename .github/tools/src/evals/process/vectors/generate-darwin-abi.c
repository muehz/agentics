#define _DARWIN_C_SOURCE 1
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <signal.h>
#include <spawn.h>
#include <stdalign.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/event.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>

#if !defined(__APPLE__) || !defined(__MACH__)
#error This diagnostic requires Darwin system headers.
#endif
#if defined(__x86_64__)
#define PROFILE "darwin-x64-le"
#elif defined(__aarch64__) || defined(__arm64__)
#define PROFILE "darwin-arm64-le"
#else
#error This diagnostic covers Darwin x64 and arm64 only.
#endif
_Static_assert(__BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__, "little endian required");
_Static_assert(sizeof(posix_spawnattr_t) == sizeof(void *), "unexpected spawn attribute representation");
_Static_assert(sizeof(posix_spawn_file_actions_t) == sizeof(void *), "unexpected file-action representation");

static void layout(const char *name, size_t size, size_t alignment, int comma) {
  printf("\"%s\":{\"size\":%zu,\"alignment\":%zu}%s", name, size,
         alignment, comma ? "," : "");
}

static void status_vector(int status, int comma) {
  printf("{\"status\":%d,\"exited\":%s,\"exitCode\":", status,
         WIFEXITED(status) ? "true" : "false");
  if (WIFEXITED(status)) printf("%d", WEXITSTATUS(status));
  else printf("null");
  printf(",\"signaled\":%s,\"signal\":", WIFSIGNALED(status) ? "true" : "false");
  if (WIFSIGNALED(status)) printf("%d", WTERMSIG(status));
  else printf("null");
  printf(",\"coreDumped\":%s}%s",
         WIFSIGNALED(status) && WCOREDUMP(status) ? "true" : "false",
         comma ? "," : "");
}

static void symbols(void) {
  static const char *const names[] = {
    "posix_spawn", "posix_spawnattr_init", "posix_spawnattr_destroy",
    "posix_spawnattr_setflags", "posix_spawnattr_setpgroup",
    "posix_spawnattr_setsigmask", "posix_spawnattr_setsigdefault",
    "posix_spawn_file_actions_init", "posix_spawn_file_actions_destroy",
    "posix_spawn_file_actions_adddup2", "posix_spawn_file_actions_addclose",
    "posix_spawn_file_actions_addinherit_np",
    "posix_spawn_file_actions_addchdir", "posix_spawn_file_actions_addchdir_np",
    "posix_spawn_file_actions_addfchdir", "posix_spawn_file_actions_addfchdir_np",
    "sigemptyset", "sigfillset", "sigdelset", "sigaction", "fcntl",
    "pipe", "pipe2", "kqueue", "kevent", "waitid", "waitpid", "kill", "close"
  };
  const size_t count = sizeof(names) / sizeof(names[0]);
  printf("\"symbols\":{");
  for (size_t i = 0; i < count; i++) {
    printf("\"%s\":%s%s", names[i],
           dlsym(RTLD_DEFAULT, names[i]) != NULL ? "true" : "false",
           i + 1 < count ? "," : "");
  }
  printf("}");
}

int main(void) {
  printf("{\"profile\":\"%s\",\"layouts\":{", PROFILE);
  layout("pointer", sizeof(void *), alignof(void *), 1);
  layout("int", sizeof(int), alignof(int), 1);
  layout("pid_t", sizeof(pid_t), alignof(pid_t), 1);
  layout("id_t", sizeof(id_t), alignof(id_t), 1);
  layout("idtype_t", sizeof(idtype_t), alignof(idtype_t), 1);
  layout("sigset_t", sizeof(sigset_t), alignof(sigset_t), 1);
  layout("spawnAttributes", sizeof(posix_spawnattr_t), alignof(posix_spawnattr_t), 1);
  layout("spawnFileActions", sizeof(posix_spawn_file_actions_t), alignof(posix_spawn_file_actions_t), 1);
  layout("siginfo_t", sizeof(siginfo_t), alignof(siginfo_t), 1);
  layout("sigaction", sizeof(struct sigaction), alignof(struct sigaction), 1);
  layout("kevent", sizeof(struct kevent), alignof(struct kevent), 1);
  layout("timespec", sizeof(struct timespec), alignof(struct timespec), 0);
  printf("},\"offsets\":{");
  printf("\"siginfoSigno\":%zu,\"siginfoCode\":%zu,\"siginfoPid\":%zu,\"siginfoStatus\":%zu,",
         offsetof(siginfo_t, si_signo), offsetof(siginfo_t, si_code),
         offsetof(siginfo_t, si_pid), offsetof(siginfo_t, si_status));
  printf("\"sigactionHandler\":%zu,\"sigactionFlags\":%zu,",
         offsetof(struct sigaction, sa_handler), offsetof(struct sigaction, sa_flags));
  printf("\"keventIdent\":%zu,\"keventFilter\":%zu,\"keventFlags\":%zu,\"keventFflags\":%zu,\"keventData\":%zu,\"keventUdata\":%zu,",
         offsetof(struct kevent, ident), offsetof(struct kevent, filter),
         offsetof(struct kevent, flags), offsetof(struct kevent, fflags),
         offsetof(struct kevent, data), offsetof(struct kevent, udata));
  printf("\"timespecSec\":%zu,\"timespecNsec\":%zu},",
         offsetof(struct timespec, tv_sec), offsetof(struct timespec, tv_nsec));
  printf("\"constants\":{");
#define CONSTANT(name, value) printf("\"%s\":%jd,", name, (intmax_t)(value))
  CONSTANT("spawnSetpgroup", POSIX_SPAWN_SETPGROUP);
  CONSTANT("spawnSetsigdef", POSIX_SPAWN_SETSIGDEF);
  CONSTANT("spawnSetsigmask", POSIX_SPAWN_SETSIGMASK);
  CONSTANT("spawnCloexecDefault", POSIX_SPAWN_CLOEXEC_DEFAULT);
  CONSTANT("pidIdType", P_PID);
  CONSTANT("waitExited", WEXITED);
  CONSTANT("waitNoHang", WNOHANG);
  CONSTANT("waitNoWait", WNOWAIT);
  CONSTANT("childExited", CLD_EXITED);
  CONSTANT("childKilled", CLD_KILLED);
  CONSTANT("childDumped", CLD_DUMPED);
  CONSTANT("sigchld", SIGCHLD);
  CONSTANT("sigkill", SIGKILL);
  CONSTANT("sigDefault", (uintptr_t)SIG_DFL);
  CONSTANT("sigIgnore", (uintptr_t)SIG_IGN);
  CONSTANT("saNoChildWait", SA_NOCLDWAIT);
  CONSTANT("openCloseOnExec", O_CLOEXEC);
  CONSTANT("openReadOnly", O_RDONLY);
  CONSTANT("dupCloseOnExec", F_DUPFD_CLOEXEC);
  CONSTANT("getDescriptorFlags", F_GETFD);
  CONSTANT("setDescriptorFlags", F_SETFD);
  CONSTANT("descriptorCloseOnExec", FD_CLOEXEC);
  CONSTANT("errnoInterrupted", EINTR);
  CONSTANT("errnoNoChild", ECHILD);
  CONSTANT("errnoNoProcess", ESRCH);
  CONSTANT("errnoPermission", EPERM);
  CONSTANT("eventProcessFilter", EVFILT_PROC);
  CONSTANT("eventAdd", EV_ADD);
  CONSTANT("eventEnable", EV_ENABLE);
  CONSTANT("eventOneShot", EV_ONESHOT);
  CONSTANT("eventError", EV_ERROR);
  CONSTANT("noteExit", (uint32_t)NOTE_EXIT);
  printf("\"noteExitStatus\":%ju},", (uintmax_t)(uint32_t)NOTE_EXITSTATUS);
#undef CONSTANT
  printf("\"waitStatusVectors\":[");
  status_vector(W_EXITCODE(0, 0), 1);
  status_vector(W_EXITCODE(1, 0), 1);
  status_vector(W_EXITCODE(23, 0), 1);
  status_vector(W_EXITCODE(255, 0), 1);
  status_vector(W_EXITCODE(0, SIGKILL), 1);
  status_vector(W_EXITCODE(0, SIGTERM), 1);
  status_vector(W_EXITCODE(0, SIGSEGV) | WCOREFLAG, 0);
  printf("],");
  symbols();
  printf("}\n");
  return ferror(stdout) ? 1 : 0;
}
