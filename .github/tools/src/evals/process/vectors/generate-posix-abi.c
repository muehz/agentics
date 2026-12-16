#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <gnu/libc-version.h>
#include <signal.h>
#include <spawn.h>
#include <stdalign.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/types.h>
#include <sys/wait.h>

#if !defined(__linux__) || !defined(__x86_64__) || !defined(__GLIBC__)
#error This generator qualifies Linux glibc x86-64 only.
#endif
#if __BYTE_ORDER__ != __ORDER_LITTLE_ENDIAN__
#error The qualified profile is little endian.
#endif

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
  printf(",\"coreDumped\":%s}%s", WIFSIGNALED(status) && WCOREDUMP(status) ? "true" : "false",
         comma ? "," : "");
}

int main(void) {
  /* Referencing these extensions makes missing development support a failure. */
  int (*chdir_action)(posix_spawn_file_actions_t *, const char *) =
      posix_spawn_file_actions_addchdir_np;
  int (*closefrom_action)(posix_spawn_file_actions_t *, int) =
      posix_spawn_file_actions_addclosefrom_np;
  if (chdir_action == NULL || closefrom_action == NULL || sizeof(void *) != 8)
    return 1;

  fprintf(stderr, "compiler=%s\nlibc=glibc-%s\narchitecture=x86_64\n",
          __VERSION__, gnu_get_libc_version());
  printf("{\"profile\":\"linux-glibc-x64-le\",\"layouts\":{");
  layout("pointer", sizeof(void *), alignof(void *), 1);
  layout("int", sizeof(int), alignof(int), 1);
  layout("pid_t", sizeof(pid_t), alignof(pid_t), 1);
  layout("sigset_t", sizeof(sigset_t), alignof(sigset_t), 1);
  layout("spawnAttributes", sizeof(posix_spawnattr_t), alignof(posix_spawnattr_t), 1);
  layout("spawnFileActions", sizeof(posix_spawn_file_actions_t), alignof(posix_spawn_file_actions_t), 1);
  layout("siginfo_t", sizeof(siginfo_t), alignof(siginfo_t), 1);
  layout("sigaction", sizeof(struct sigaction), alignof(struct sigaction), 0);
  printf("},\"offsets\":{\"siginfoSigno\":%zu,\"siginfoCode\":%zu,\"siginfoPid\":%zu,\"siginfoStatus\":%zu,\"sigactionHandler\":%zu,\"sigactionFlags\":%zu},",
         offsetof(siginfo_t, si_signo), offsetof(siginfo_t, si_code),
         offsetof(siginfo_t, si_pid), offsetof(siginfo_t, si_status),
         offsetof(struct sigaction, sa_handler), offsetof(struct sigaction, sa_flags));
  printf("\"constants\":{\"spawnSetpgroup\":%d,\"spawnSetsigdef\":%d,\"spawnSetsigmask\":%d,\"pidIdType\":%d,\"waitExited\":%d,\"waitNoHang\":%d,\"waitNoWait\":%d,\"childExited\":%d,\"childKilled\":%d,\"childDumped\":%d,\"sigchld\":%d,\"sigkill\":%d,\"sigDefault\":%ju,\"sigIgnore\":%ju,\"saNoChildWait\":%d,\"openCloseOnExec\":%d,\"openReadOnly\":%d,\"dupCloseOnExec\":%d,\"errnoInterrupted\":%d,\"errnoNoChild\":%d,\"errnoNoProcess\":%d},",
         POSIX_SPAWN_SETPGROUP, POSIX_SPAWN_SETSIGDEF, POSIX_SPAWN_SETSIGMASK,
         P_PID, WEXITED, WNOHANG, WNOWAIT, CLD_EXITED, CLD_KILLED, CLD_DUMPED,
         SIGCHLD, SIGKILL, (uintmax_t)(uintptr_t)SIG_DFL,
         (uintmax_t)(uintptr_t)SIG_IGN, SA_NOCLDWAIT, O_CLOEXEC, O_RDONLY,
         F_DUPFD_CLOEXEC, EINTR, ECHILD, ESRCH);
  printf("\"waitStatusVectors\":[");
  status_vector(0, 1);
  status_vector(23 << 8, 1);
  status_vector(SIGKILL, 1);
  status_vector(SIGSEGV | 0x80, 0);
  printf("]}\n");
  return ferror(stdout) ? 1 : 0;
}
