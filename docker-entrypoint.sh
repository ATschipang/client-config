#!/bin/sh
set -e

WRITABLE_DIRS="/code/configStorage /code/tmp"

if [ "$(id -u)" = "0" ]; then
  # Volumes created by older images (running as root) are owned by root
  # hand them over to the unprivileged app user before dropping privileges
  for dir in $WRITABLE_DIRS; do
    if [ -d "$dir" ]; then
      find "$dir" \! -user node -exec chown node:node {} + \
        || echo "WARN: could not change ownership of $dir, writes may fail" >&2
    fi
  done
  # Topic views and organization designs share the explicitly configured data
  # directory. Hand it over in the same way when it is owned by root.
  if [ "${TOPIC_VIEWS_ENABLED:-false}" = "true" ]; then
    case "${TOPIC_VIEWS_DATA_DIR:-}" in
      /*) ;;
      *) echo "TOPIC_VIEWS_DATA_DIR must be absolute" >&2; exit 1 ;;
    esac
    if [ "$TOPIC_VIEWS_DATA_DIR" = "/" ]; then
      echo "TOPIC_VIEWS_DATA_DIR must not be the filesystem root" >&2
      exit 1
    fi
    mkdir -p "$TOPIC_VIEWS_DATA_DIR"
    find "$TOPIC_VIEWS_DATA_DIR" \! -user node -exec chown node:node {} +
  fi
  exec su-exec node "$@"
fi

exec "$@"
