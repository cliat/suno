# suno Commands

Local:

```bash
deno task run --help
deno task version
deno task version:compare -- HEAD~1
deno task run auth
```

Published:

```bash
deno x jsr:@cliat/suno/cli --help
deno install -g -A jsr:@cliat/suno/cli
```

Compile:

```bash
deno task compile
deno task compile:linux-x64
deno task compile:linux-arm64
deno task compile:windows-x64
deno task compile:macos-x64
deno task compile:macos-arm64
```

Auth:

```bash
suno auth
suno auth get-cookies
suno auth get-cookies --browser <browser>
suno auth login
suno auth login --timeout 10m
suno --session-path ~/.auth/cliat@suno.json auth
```

Create and poll:

```bash
suno songs create --prompt "a bright indie pop song about a rainy commute" --style "indie pop"
suno songs create --prompt "cinematic instrumental for a launch video" --style "cinematic" --instrumental
suno songs get <song-or-job-id>
suno songs wait <song-or-job-id> --timeout 10m
```

Download:

```bash
suno songs download <song-id> --out ./downloads
suno songs download <song-id> -o ./downloads
```

JSON output for scripts and agents:

```bash
suno --json auth
suno --json songs create --prompt "a bright indie pop song about a rainy commute"
suno --json songs get <song-or-job-id>
```

Rules:

- Put global flags such as `--json` and `--session-path, -s` before the command
  path.
- Put command flags such as `--style`, `--timeout`, and `--out, -o` after the
  command.
- Use `--json` when another agent or script will parse output.
- `auth login` and `auth get-cookies` both save the default fetch session.
- `songs create` is the only write command in the main workflow.
- `deno task version` prints the current package version.
- `deno task version:compare -- <git-ref>` compares the current version to a
  previous `deno.json` version from git history.
