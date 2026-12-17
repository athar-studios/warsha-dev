#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/fs.h>
#include <stdio.h>
#include <string.h>
#include <sys/syscall.h>
#include <unistd.h>

#ifndef RENAME_NOREPLACE
#error "RENAME_NOREPLACE must be defined by <linux/fs.h>"
#endif

_Static_assert(RENAME_NOREPLACE == (1U << 0), "RENAME_NOREPLACE must equal 1");

int main(int argc, char **argv) {
  if (argc != 3 || argv[1][0] == '\0' || argv[2][0] == '\0') {
    fprintf(stderr, "Usage: %s <src> <dst>\n", argc > 0 ? argv[0] : "rename-noreplace");
    return 2;
  }

  const char *src = argv[1];
  const char *dst = argv[2];

  long rc = syscall(SYS_renameat2, AT_FDCWD, src, AT_FDCWD, dst, (unsigned int)RENAME_NOREPLACE);
  if (rc == 0) {
    return 0;
  }

  int err = errno;
  if (err == EEXIST) {
    fprintf(stderr, "EEXIST: destination already exists: %s\n", dst);
    return 17;
  }

  fprintf(stderr, "renameat2(RENAME_NOREPLACE) failed (errno=%d): %s\n", err, strerror(err));
  return 1;
}
