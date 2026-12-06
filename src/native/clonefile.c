/* macOS strict clone-only helper. No copy or hard-link fallback. */
#include <sys/clonefile.h>
#include <sys/stat.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int read_path(FILE *manifest, char **buffer, size_t *capacity) {
    ssize_t length = getdelim(buffer, capacity, '\0', manifest);
    if (length < 0) return feof(manifest) && !ferror(manifest) ? 0 : -1;
    return length > 1 && (*buffer)[length - 1] == '\0' ? 1 : -1;
}

int main(int argc, char **argv) {
    if (argc != 2) {
        fputs("Usage: clonefile-helper MANIFEST\n", stderr);
        return EXIT_FAILURE;
    }
    FILE *manifest = fopen(argv[1], "rb");
    if (!manifest) {
        perror("open clone manifest");
        return EXIT_FAILURE;
    }

    char *source = NULL, *destination = NULL;
    size_t source_capacity = 0, destination_capacity = 0;
    int result = EXIT_FAILURE;
    for (;;) {
        int status = read_path(manifest, &source, &source_capacity);
        if (status == 0) {
            result = EXIT_SUCCESS;
            break;
        }
        if (status != 1 || read_path(manifest, &destination, &destination_capacity) != 1) {
            fputs("Invalid clone manifest\n", stderr);
            break;
        }

        struct stat info;
        if (lstat(source, &info) != 0) {
            perror("lstat clone source");
            break;
        }
        if (!S_ISREG(info.st_mode)) {
            fputs("Clone source must be a regular file\n", stderr);
            break;
        }
        // clonefile refuses an existing destination and unsupported volumes.
        // Never retry using ordinary copyfile or link.
        if (clonefile(source, destination, CLONE_NOFOLLOW) != 0) {
            const int error = errno;
            fprintf(stderr, "clonefile failed (errno %d): %s -> %s: %s\n",
                    error, source, destination, strerror(error));
            break;
        }
    }

    free(source);
    free(destination);
    if (fclose(manifest) != 0) result = EXIT_FAILURE;
    return result;
}
