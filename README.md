# Docker-Compose Management

Version: 1.2.23

Open docker-compose management cli

## Setup

Installation: `npm i -g @sapphirecode/dcm`

Each service has its own folder under `services/` all necessary docker-compose
files and configs should be stored there.

> Docker-compose files have to be named `docker-compose.yml` and be at the top
> level of each individual service folder.

In `dependencies.json` all dependencies of a service can be defined. The start
and stop order of services is determined by the dependencies.

The file `passive.json` can be used to deactivate services, those will not be
started automatically, but they can be started manually by running
`docker-compose up -d` in the service's folder or by including the flag
`--include-passive` when using the cli.

Networks can be defined in `networks.json`. Available options are `internal` to
set docker's network internal flag and `subnet` to define a specific subnet for
a network. With `interface_name` you can specify the interface name for the
network.

Volume settings are placed in `volumes.json`. By default all volumes in this
file are added to the backup filter. To prevent them from getting backed up, set
the option `backup` to false. Additionally single folders can be excluded from
the backup using the `backup_exclude` option. Instead of backing up the whole
volume, you can use `backup_include` to include only specific folders.

## Secrets (optional)

If a `secrets.json` exists in the working directory, dcm decrypts sops
encrypted env files on every invocation, before any compose command runs.
That covers manual runs as well as the boot starter, and picks up changed or
newly added secrets without extra steps.

```json
{
  "enabled": true,
  "age_key_file": "/var/lib/sops-nix/key",
  "source_directory": "./secrets",
  "target_directory": "./services"
}
```

Options:

- `enabled`: set to `false` to skip decryption entirely
- `age_key_file`: age key used by sops (required)
- `source_directory`: where the encrypted `<service>.env` files live (default `./secrets`)
- `target_directory`: services root (default `./services`)
- `target_file_name`: name of the decrypted file per service (default `secrets.env`)
- `sops_binary`, `input_type`, `output_type`: override the sops invocation if needed
- `files`: list of literal files to decrypt (see below)

### Literal files

Some consumers need a real file instead of an environment variable: an OpenDKIM
signing key, a certificate, a private key. Add them to `files`:

```json
{
  "enabled": true,
  "age_key_file": "/var/lib/sops-nix/key",
  "files": [
    {
      "source": "./secrets/mail-dkim.yaml",
      "key": "dkim_private_key",
      "target": "./services/mail/opendkim/keys/scode.ovh/mail.private",
      "mode": "0644"
    },
    {
      "source": "./secrets/cert.pem",
      "target": "./services/mail/cert.pem"
    }
  ]
}
```

- `source`: sops encrypted file
- `target`: path to write; the parent directory is created
- `key`: optional. With `key`, that single value is read from the decrypted
  file and written with a trailing newline; without it the source is decrypted
  as a whole (binary input and output by default, which keeps per-file
  `input_type`/`output_type` overrides possible)
- `mode`: octal permissions for the written file (default `0600`)

The target is rewritten on every run, so a rotated secret lands with the next
`dcm up`. Any error (missing source, missing key, sops failure) aborts the run.

Each `secrets/<service>.env` is decrypted to `services/<service>/secrets.env`
(mode 0600). A decryption failure aborts the run instead of starting containers
with missing values. Use `--no-secrets` to disable the feature for a single run.

When `secrets.env` exists for a service, dcm passes `--env-file .env --env-file
secrets.env` (the `.env` part only when that file exists) to every `docker
compose` call for that service. Compose disables its automatic `.env` loading as
soon as a `--env-file` is given, so the `.env` has to be listed explicitly to
keep `$VAR` interpolation working; secrets are listed last and therefore win
when both files define the same key. The `.env` stays untouched and is neither
read from nor written by dcm. Services that need the values as container
environment can add `secrets.env` to their `env_file:` list in
`docker-compose.yml`.

## Commands

Global Options:

- `--delay=<seconds>`: Delay before executing the command

1. Pulling images: `pull`

This command simply pulls all images and exits.

1. Starting services: `up`

This command starts all services in the correct order and creates the necessary
networks and volumes if they don't already exist. Available options are:
`--pull` to pull images before starting the services and `--include-passive` to
include passive services.

1. Stopping services: `down`

Stops all services including the passive ones.

1. Restarting services: `restart`

Restarts all services, has the same effect as running `down` and `up`
separately.

1. Creating a backup filter: `create_filter`

Creates a filter file for rsync to create a backup of all configured volumes.
