/*
 * macOS snapshot helper for the Agentics comparison harness.
 *
 * Node cannot open a name relative to a directory descriptor and macOS has no
 * procfs or O_PATH, so this helper is the smallest native piece that can bind
 * every step of a walk to the previous step's descriptor and still never open
 * a name that might have been replaced:
 *
 *   - The root and every directory are opened one component at a time with
 *     openat(O_DIRECTORY | O_NOFOLLOW). A link in the path, or a directory
 *     replaced by a link, fails the open itself instead of redirecting it. A
 *     FIFO put in a directory's place is refused with no side effect.
 *   - Every entry is classified with fstatat(AT_SYMLINK_NOFOLLOW) first.
 *     Links are read with readlinkat. FIFOs, sockets and devices are omitted
 *     from the result and never opened. open(2) flags such as O_EVTONLY and
 *     O_SYMLINK are not used for any of this: they still open a FIFO.
 *   - An ordinary file is never opened by its name in the tree. It is cloned
 *     with clonefileat(CLONE_NOFOLLOW) into a private directory, which the
 *     kernel refuses for a FIFO, socket or device, and the private copy is
 *     opened instead. This needs APFS and a clone directory on the same volume.
 *
 * Trust boundary: the only mutators this helper defends against are processes
 * that change the source tree. The clone directory, the helper binary and this
 * process are trusted. A 0700 directory keeps other users out but does nothing
 * against another process with the same effective user id, so a same-user
 * process that tampers with the clone directory during a snapshot is out of
 * scope. What the helper still does in that case: it opens a clone with
 * O_NOFOLLOW | O_NONBLOCK, never blocks, requires an ordinary file with the
 * clone's device and inode number, and returns no data from anything else.
 *
 * Request on stdin: NUL-terminated fields, in order: deadline (epoch ms),
 * entry limit, depth limit, per-file byte limit, total byte limit, absolute
 * clone directory (owned by the caller, mode 0700), absolute root, then
 * explicit exclusions (relative paths). The root ".git" entry is always
 * excluded.
 *
 * Success: one JSON object on stdout and exit 0. Failure: a fixed code on
 * stderr as {"error":"SNAPSHOT_...","nativeCode":"E..."} and a nonzero exit;
 * stdout is then meaningless. No path or system message is ever reported.
 *
 * Build flag AGENTICS_SNAPSHOT_TEST_HOOKS adds pause points for race tests. The
 * production build never defines it.
 */
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/clonefile.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#define REQUEST_MAX (4u * 1024u * 1024u)
#define PATH_BUFFER 40000
#define CHUNK 49152 /* multiple of 3 so base64 needs no carry between chunks */
#define OUT_BUFFER (1u << 20)

typedef struct {
  uint64_t deadline_ms, entries, depth, file_bytes, total_bytes;
} Limits;

static Limits limits;
static uint64_t entry_count, total_bytes_read;
static char rel_path[PATH_BUFFER];
static size_t rel_len;
static char **exclusions;
static size_t exclusion_count;

static unsigned char out_buf[OUT_BUFFER];
static size_t out_len;

static const char *errno_name(int e) {
  switch (e) {
  case ENOENT: return "ENOENT";
  case EACCES: return "EACCES";
  case EPERM: return "EPERM";
  case EIO: return "EIO";
  case ENOTDIR: return "ENOTDIR";
  case ELOOP: return "ELOOP";
  case EMFILE: return "EMFILE";
  case ENFILE: return "ENFILE";
  case EXDEV: return "EXDEV";
  case ENOTSUP: return "ENOTSUP";
  default: return NULL;
  }
}

static void write_all(int fd, const void *data, size_t n) {
  const unsigned char *p = data;
  while (n) {
    ssize_t w = write(fd, p, n);
    if (w < 0 && errno == EINTR) continue;
    if (w <= 0) _exit(2);
    p += (size_t)w;
    n -= (size_t)w;
  }
}

static _Noreturn void fail(const char *code, int e) {
  char msg[160];
  const char *name = e ? errno_name(e) : NULL;
  int n = name ? snprintf(msg, sizeof msg, "{\"error\":\"%s\",\"nativeCode\":\"%s\"}", code, name)
               : snprintf(msg, sizeof msg, "{\"error\":\"%s\"}", code);
  write_all(2, msg, (size_t)n);
  _exit(1);
}

static void out_flush(void) {
  write_all(1, out_buf, out_len);
  out_len = 0;
}
static void out_bytes(const void *data, size_t n) {
  const unsigned char *p = data;
  while (n) {
    size_t room = OUT_BUFFER - out_len, part = n < room ? n : room;
    memcpy(out_buf + out_len, p, part);
    out_len += part;
    p += part;
    n -= part;
    if (out_len == OUT_BUFFER) out_flush();
  }
}
static void out_str(const char *s) { out_bytes(s, strlen(s)); }

static const char b64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/* Encode a whole buffer; callers pass multiples of three except for the last. */
static void out_base64(const unsigned char *p, size_t n) {
  char quad[4];
  size_t i = 0;
  for (; i + 3 <= n; i += 3) {
    quad[0] = b64[p[i] >> 2];
    quad[1] = b64[((p[i] & 3) << 4) | (p[i + 1] >> 4)];
    quad[2] = b64[((p[i + 1] & 15) << 2) | (p[i + 2] >> 6)];
    quad[3] = b64[p[i + 2] & 63];
    out_bytes(quad, 4);
  }
  if (n - i == 1) {
    quad[0] = b64[p[i] >> 2];
    quad[1] = b64[(p[i] & 3) << 4];
    quad[2] = quad[3] = '=';
    out_bytes(quad, 4);
  } else if (n - i == 2) {
    quad[0] = b64[p[i] >> 2];
    quad[1] = b64[((p[i] & 3) << 4) | (p[i + 1] >> 4)];
    quad[2] = b64[(p[i + 1] & 15) << 2];
    quad[3] = '=';
    out_bytes(quad, 4);
  }
}

static int utf8_valid(const unsigned char *s, size_t n) {
  for (size_t i = 0; i < n;) {
    unsigned char c = s[i];
    size_t extra;
    uint32_t cp;
    if (c < 0x80) { i++; continue; }
    if (c >= 0xC2 && c <= 0xDF) { extra = 1; cp = c & 0x1F; }
    else if (c >= 0xE0 && c <= 0xEF) { extra = 2; cp = c & 0x0F; }
    else if (c >= 0xF0 && c <= 0xF4) { extra = 3; cp = c & 0x07; }
    else return 0;
    if (i + extra >= n) return 0;
    for (size_t k = 1; k <= extra; k++) {
      if ((s[i + k] & 0xC0) != 0x80) return 0;
      cp = (cp << 6) | (s[i + k] & 0x3F);
    }
    if ((extra == 2 && (cp < 0x800 || (cp >= 0xD800 && cp <= 0xDFFF))) ||
        (extra == 3 && (cp < 0x10000 || cp > 0x10FFFF)))
      return 0;
    i += extra + 1;
  }
  return 1;
}

static void out_json_string(const char *s, size_t n) {
  char esc[8];
  out_str("\"");
  for (size_t i = 0; i < n; i++) {
    unsigned char c = (unsigned char)s[i];
    if (c == '"' || c == '\\') { esc[0] = '\\'; esc[1] = (char)c; out_bytes(esc, 2); }
    else if (c < 0x20) { int k = snprintf(esc, sizeof esc, "\\u%04x", c); out_bytes(esc, (size_t)k); }
    else out_bytes(&c, 1);
  }
  out_str("\"");
}

static uint64_t now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_REALTIME, &ts);
  return (uint64_t)ts.tv_sec * 1000u + (uint64_t)ts.tv_nsec / 1000000u;
}
static void check_deadline(void) {
  if (now_ms() >= limits.deadline_ms) fail("SNAPSHOT_TIMEOUT", 0);
}

#ifdef AGENTICS_SNAPSHOT_TEST_HOOKS
/* AGENTICS_SNAPSHOT_HOOK="point:name:control" pauses once at the matching point. */
static const char *hook_clone_path;
static void hook(const char *point, const char *name) {
  const char *spec = getenv("AGENTICS_SNAPSHOT_HOOK");
  if (!spec) return;
  char want[PATH_MAX + 64];
  size_t plen = strlen(point), nlen = strlen(name);
  if (strncmp(spec, point, plen) || spec[plen] != ':' || strncmp(spec + plen + 1, name, nlen) ||
      spec[plen + 1 + nlen] != ':')
    return;
  const char *control = spec + plen + nlen + 2;
  snprintf(want, sizeof want, "%s.reached", control);
  int marker = open(want, O_WRONLY | O_CREAT, 0600);
  if (marker >= 0) { /* the pid lets a test prove the helper was stopped */
    char pid[24];
    int n = snprintf(pid, sizeof pid, "%d\n", (int)getpid());
    if (write(marker, pid, (size_t)n) < 0) _exit(2);
    if (hook_clone_path && write(marker, hook_clone_path, strlen(hook_clone_path)) < 0) _exit(2);
    close(marker);
  }
  snprintf(want, sizeof want, "%s.go", control);
  for (int i = 0; i < 10000; i++) {
    if (access(want, F_OK) == 0) return;
    usleep(1000);
  }
}
#else
#define hook(point, name) ((void)0)
#endif

static int is_excluded(void) {
  if (rel_len == 4 && !memcmp(rel_path, ".git", 4)) return 1;
  for (size_t i = 0; i < exclusion_count; i++)
    if (strlen(exclusions[i]) == rel_len && !memcmp(exclusions[i], rel_path, rel_len)) return 1;
  return 0;
}

static int open_directory(int parent, const char *name) {
  return openat(parent, name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
}

static int first_entry = 1;
static void begin_entry(const char *kind) {
  if (!first_entry) out_str(",");
  first_entry = 0;
  out_json_string(rel_path, rel_len);
  out_str(":{\"kind\":\"");
  out_str(kind);
  out_str("\",\"dataBase64\":\"");
}
static void end_entry(void) { out_str("\"}"); }

static int compare_names(const void *a, const void *b) {
  return strcmp(*(char *const *)a, *(char *const *)b);
}

static void emit_symlink(int dir, const char *name) {
  char target[PATH_MAX + 1];
  ssize_t n = readlinkat(dir, name, target, sizeof target);
  if (n < 0) fail("SNAPSHOT_NATIVE", errno);
  total_bytes_read += (uint64_t)n;
  if (total_bytes_read > limits.total_bytes) fail("SNAPSHOT_BYTE_LIMIT", 0);
  begin_entry("symlink");
  out_base64((const unsigned char *)target, (size_t)n);
  end_entry();
}

/* A directory whose path is private to this snapshot; clones are made here. */
static int clone_dir = -1;
static uint64_t clone_count;

/*
 * Capture an ordinary file without ever opening its name in the tree.
 *
 * Any open(2) of a name that was only classified earlier can be raced: a FIFO
 * put in its place is opened for read, which a blocked writer can see, whatever
 * the flags. clonefileat acts on the name inside the kernel and refuses anything
 * but regular files, directories and links, so a FIFO is rejected with no open.
 * The clone then lives in a 0700 directory that keeps other users out, where it
 * is classified again and opened. Another process with the same user id could
 * still replace it; that is outside the trust boundary stated above.
 */
static void emit_file(int dir, const char *name, const struct stat *classified) {
  if ((uint64_t)classified->st_size > limits.file_bytes) fail("SNAPSHOT_FILE_LIMIT", 0);
  hook("open-file", name);
  char clone[32];
  snprintf(clone, sizeof clone, "c%llu", (unsigned long long)++clone_count);
  if (clonefileat(dir, name, clone_dir, clone, CLONE_NOFOLLOW | CLONE_NOOWNERCOPY) != 0) {
    int e = errno;
    struct stat now;
    if (fstatat(dir, name, &now, AT_SYMLINK_NOFOLLOW) == 0 && !S_ISREG(now.st_mode))
      fail("SNAPSHOT_IDENTITY", 0); /* replaced by a FIFO, socket, device or similar */
    if (e == EXDEV || e == ENOTSUP) fail("SNAPSHOT_CAPABILITY_UNAVAILABLE", e);
    fail("SNAPSHOT_NATIVE", e);
  }
  struct stat copy;
  if (fstatat(clone_dir, clone, &copy, AT_SYMLINK_NOFOLLOW) != 0) fail("SNAPSHOT_NATIVE", errno);
  /* A link or a directory tree here means the name was replaced after classification. */
  if (!S_ISREG(copy.st_mode)) fail("SNAPSHOT_IDENTITY", 0);
  if (copy.st_size != classified->st_size ||
      copy.st_mtimespec.tv_sec != classified->st_mtimespec.tv_sec ||
      copy.st_mtimespec.tv_nsec != classified->st_mtimespec.tv_nsec)
    fail("SNAPSHOT_IDENTITY", 0);
  hook("clone-open", name);
  int fd = openat(clone_dir, clone, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_NOCTTY | O_CLOEXEC);
  if (fd < 0) {
    int e = errno;
    fail(e == ELOOP || e == ENXIO || e == ENOTDIR || e == EISDIR ? "SNAPSHOT_IDENTITY" : "SNAPSHOT_NATIVE", e);
  }
  struct stat opened;
  if (fstat(fd, &opened) != 0) fail("SNAPSHOT_NATIVE", errno);
  if (!S_ISREG(opened.st_mode) || opened.st_dev != copy.st_dev || opened.st_ino != copy.st_ino)
    fail("SNAPSHOT_IDENTITY", 0);
  begin_entry("file");
  static unsigned char chunk[CHUNK];
  uint64_t size = 0;
  for (;;) {
    /* Fill the chunk so only the last one can be shorter than a multiple of three. */
    size_t filled = 0;
    while (filled < sizeof chunk) {
      check_deadline();
      ssize_t n = read(fd, chunk + filled, sizeof chunk - filled);
      if (n < 0 && errno == EINTR) continue;
      if (n < 0) fail("SNAPSHOT_NATIVE", errno);
      if (n == 0) break;
      filled += (size_t)n;
      size += (uint64_t)n;
      total_bytes_read += (uint64_t)n;
      if (size > limits.file_bytes) fail("SNAPSHOT_FILE_LIMIT", 0);
      if (total_bytes_read > limits.total_bytes) fail("SNAPSHOT_BYTE_LIMIT", 0);
    }
    out_base64(chunk, filled);
    if (filled < sizeof chunk) break;
  }
  close(fd);
  unlinkat(clone_dir, clone, 0);
  end_entry();
}

static void walk(int dir, uint64_t depth) {
  if (depth > limits.depth) fail("SNAPSHOT_DEPTH_LIMIT", 0);
  int listing = fcntl(dir, F_DUPFD_CLOEXEC, 0);
  if (listing < 0) fail("SNAPSHOT_NATIVE", errno);
  DIR *stream = fdopendir(listing);
  if (!stream) {
    int e = errno;
    close(listing);
    fail("SNAPSHOT_NATIVE", e);
  }
  char **names = NULL;
  size_t count = 0, capacity = 0;
  size_t saved = rel_len;
  for (;;) {
    check_deadline();
    errno = 0;
    struct dirent *entry = readdir(stream);
    if (!entry) {
      if (errno) fail("SNAPSHOT_NATIVE", errno);
      break;
    }
    const char *name = entry->d_name;
    if (!strcmp(name, ".") || !strcmp(name, "..")) continue;
    size_t length = strlen(name);
    if (!length || !utf8_valid((const unsigned char *)name, length)) fail("SNAPSHOT_NATIVE", 0);
    if (saved + length + 2 > sizeof rel_path) fail("SNAPSHOT_NATIVE", 0);
    if (saved) rel_path[rel_len++] = '/';
    memcpy(rel_path + rel_len, name, length);
    rel_len += length;
    int skip = is_excluded();
    rel_len = saved;
    if (skip) continue;
    if (++entry_count > limits.entries) fail("SNAPSHOT_ENTRY_LIMIT", 0);
    if (count == capacity) {
      capacity = capacity ? capacity * 2 : 64;
      char **grown = realloc(names, capacity * sizeof *names);
      if (!grown) fail("SNAPSHOT_NATIVE", 0);
      names = grown;
    }
    names[count] = strdup(name);
    if (!names[count]) fail("SNAPSHOT_NATIVE", 0);
    count++;
  }
  closedir(stream);
  qsort(names, count, sizeof *names, compare_names);
  for (size_t i = 1; i < count; i++)
    if (!strcmp(names[i - 1], names[i])) fail("SNAPSHOT_NATIVE", 0); /* directory changed while listed */

  for (size_t i = 0; i < count; i++) {
    const char *name = names[i];
    size_t length = strlen(name);
    if (saved) rel_path[rel_len++] = '/';
    memcpy(rel_path + rel_len, name, length);
    rel_len += length;
    check_deadline();
    struct stat st;
    if (fstatat(dir, name, &st, AT_SYMLINK_NOFOLLOW) != 0) fail("SNAPSHOT_NATIVE", errno);
    hook("classified", name);
    switch (st.st_mode & S_IFMT) {
    case S_IFDIR: {
      int child = open_directory(dir, name);
      if (child < 0) {
        int e = errno;
        fail(e == ELOOP || e == ENOTDIR ? "SNAPSHOT_IDENTITY" : "SNAPSHOT_NATIVE", e);
      }
      struct stat opened;
      if (fstat(child, &opened) != 0) fail("SNAPSHOT_NATIVE", errno);
      if (!S_ISDIR(opened.st_mode) || opened.st_dev != st.st_dev || opened.st_ino != st.st_ino)
        fail("SNAPSHOT_IDENTITY", 0);
      walk(child, depth + 1);
      close(child);
      break;
    }
    case S_IFLNK: emit_symlink(dir, name); break;
    case S_IFREG: emit_file(dir, name, &st); break;
    /* FIFO, socket and device entries are omitted, as on the other backends, and never opened. */
    default: break;
    }
    rel_len = saved;
  }
  for (size_t i = 0; i < count; i++) free(names[i]);
  free(names);
}

/*
 * Open an absolute path one component at a time, never following a link. A link
 * in any component, including the last, fails the open of that component.
 */
static int open_path(const char *path, const char *link_code, int with_hook) {
  int anchor = open("/", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  if (anchor < 0) fail("SNAPSHOT_NATIVE", errno);
  for (const char *p = path; *p;) {
    while (*p == '/') p++;
    if (!*p) break;
    const char *end = p;
    while (*end && *end != '/') end++;
    size_t length = (size_t)(end - p);
    char part[NAME_MAX + 1];
    if (length > NAME_MAX || (length == 1 && p[0] == '.') || (length == 2 && p[0] == '.' && p[1] == '.'))
      fail("SNAPSHOT_PROTOCOL", 0);
    memcpy(part, p, length);
    part[length] = 0;
    if (with_hook) hook("root-component", part);
    int next = open_directory(anchor, part);
    if (next < 0) {
      int e = errno;
      fail(e == ELOOP || e == ENOTDIR ? link_code : "SNAPSHOT_NATIVE", e);
    }
    close(anchor);
    anchor = next;
    p = end;
  }
  return anchor;
}

static uint64_t parse_limit(const char *s) {
  if (!*s || strlen(s) > 19) fail("SNAPSHOT_PROTOCOL", 0);
  uint64_t value = 0;
  for (; *s; s++) {
    if (*s < '0' || *s > '9') fail("SNAPSHOT_PROTOCOL", 0);
    value = value * 10 + (uint64_t)(*s - '0');
  }
  return value;
}

int main(void) {
  static char request[REQUEST_MAX];
  size_t used = 0;
  for (;;) {
    ssize_t n = read(0, request + used, sizeof request - used);
    if (n < 0 && errno == EINTR) continue;
    if (n < 0) fail("SNAPSHOT_PROTOCOL", 0);
    if (n == 0) break;
    used += (size_t)n;
    if (used == sizeof request) fail("SNAPSHOT_PROTOCOL", 0);
  }
  char *fields[16384];
  size_t field_count = 0;
  for (size_t at = 0; at < used;) {
    if (field_count == sizeof fields / sizeof *fields) fail("SNAPSHOT_PROTOCOL", 0);
    fields[field_count++] = request + at;
    size_t length = strnlen(request + at, used - at);
    if (at + length >= used) fail("SNAPSHOT_PROTOCOL", 0); /* last field lacks its NUL */
    at += length + 1;
  }
  if (field_count < 7) fail("SNAPSHOT_PROTOCOL", 0);
  limits.deadline_ms = parse_limit(fields[0]);
  limits.entries = parse_limit(fields[1]);
  limits.depth = parse_limit(fields[2]);
  limits.file_bytes = parse_limit(fields[3]);
  limits.total_bytes = parse_limit(fields[4]);
  const char *clones = fields[5], *root = fields[6];
  exclusions = &fields[7];
  exclusion_count = field_count - 7;
  if (clones[0] != '/' || root[0] != '/') fail("SNAPSHOT_PROTOCOL", 0);
  for (size_t i = 0; i < exclusion_count; i++)
    if (!*exclusions[i] || exclusions[i][0] == '/') fail("SNAPSHOT_PROTOCOL", 0);

  check_deadline();
  int anchor = open_path(root, "SNAPSHOT_ANCESTOR", 1);

  /* The clone directory must be ours alone, on the same APFS volume as the tree. */
#ifdef AGENTICS_SNAPSHOT_TEST_HOOKS
  hook_clone_path = clones;
#endif
  clone_dir = open_path(clones, "SNAPSHOT_PROTOCOL", 0);
  struct stat cs;
  if (fstat(clone_dir, &cs) != 0) fail("SNAPSHOT_NATIVE", errno);
  if (!S_ISDIR(cs.st_mode) || cs.st_uid != geteuid() || (cs.st_mode & 077)) fail("SNAPSHOT_PROTOCOL", 0);
  struct statfs tree_fs, clone_fs;
  if (fstatfs(anchor, &tree_fs) != 0 || fstatfs(clone_dir, &clone_fs) != 0) fail("SNAPSHOT_NATIVE", errno);
  if (strcmp(tree_fs.f_fstypename, "apfs") || strcmp(clone_fs.f_fstypename, "apfs"))
    fail("SNAPSHOT_CAPABILITY_UNAVAILABLE", ENOTSUP);
  if (memcmp(&tree_fs.f_fsid, &clone_fs.f_fsid, sizeof tree_fs.f_fsid))
    fail("SNAPSHOT_CAPABILITY_UNAVAILABLE", EXDEV);

  out_str("{\"files\":{");
  walk(anchor, 0);
  out_str("}}");
  out_flush();
  close(anchor);
  close(clone_dir);
  return 0;
}
