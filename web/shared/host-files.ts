/** Headers of `takode cp`'s part requests (`/api/takode/files/part`). */

/** Size of the whole file a part was read from. */
export const FILE_SIZE_HEADER = "x-takode-file-size";
/** `1` when the body is gzipped; not `Content-Encoding`, so it crosses proxies and links as it is. */
export const FILE_PART_GZIP_HEADER = "x-takode-part-gzip";
