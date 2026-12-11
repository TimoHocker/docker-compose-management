# Changelog

## Unreleased

- fix: attribute failures to the service they came from ("Error while starting <service>"),
  including build failures, instead of only printing a stack trace
- fix: parse the docker pull progress stream line by line; a chunk can carry several JSON
  objects, which used to crash with "Unexpected non-whitespace character after JSON"
- fix: surface `error` messages from the pull stream with the image name

## 1.3.0

- feat: add support for handling secrets with `secrets.env` files

- fix: include stdout/stderr of failing commands in the thrown error, instead of only
  the exit code; the child's stderr is also no longer dropped when a logger is attached
  (an attached logger took the streaming path, so `docker compose up` failures surfaced
  as a bare "exited with code 1")

## 1.2.0

- start containers in parallel to speed up startup
- fix: only read current state from docker when necessary

## 1.1.1

Added `interface_name` to `networks.json` to specify the interface name for the network.

## 1.1.0

Added `backup_include` to `volumes.json` to include only specific folders in the
backup.

## 1.0.0

Initial release
