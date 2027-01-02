# Bobber

Bobber gives you and your AI assistant a local web page that stays up to date alongside your conversation.

[中文](README-zh.md)

## Why Bobber?

While you discuss one feature with your assistant, tests finish on a second feature and a reviewer weighs in on a third.

You can ask for a progress update. A few minutes later, the answer may already be out of date.

**Some things are worth keeping in view.**

![Example of pending work grouped into critical alerts, pull requests, planned features and user feedback](imgs/work-en.svg)

The page updates whenever your assistant saves progress to Bobber.

## Install

Send this to an AI assistant that can run commands on your computer.

```text
Install Bobber and its English skill.
Get the release from https://github.com/sien75/Bobber/releases/latest

1. Download the latest release for my OS and CPU and note its tag.
2. Verify the archive against that release’s SHA256SUMS before putting bobber on my PATH.
3. Download skills/bobber/SKILL.md separately from the source at that tag.
   Save it as bobber/SKILL.md in the current AI tool’s global skills directory.
4. Run bobber --version and verify that the installed skill matches the English source.
5. Start the server, open the home page and report the version and installed skill path.
```

To install manually, download a build from [GitHub Releases](https://github.com/sien75/Bobber/releases/latest), verify it and extract `bobber` into a directory on your `PATH`. No Zig installation is required.

The archive contains only the CLI. Save the [English skill](skills/bobber/SKILL.md) from the same release tag as `bobber/SKILL.md` in your AI tool’s global skills directory.

| System | ARM64 | x64 |
| --- | --- | --- |
| macOS | [Apple silicon](https://github.com/sien75/Bobber/releases/latest/download/bobber-macos-arm64.tar.gz) | [Intel](https://github.com/sien75/Bobber/releases/latest/download/bobber-macos-x64.tar.gz) |
| Linux | [aarch64](https://github.com/sien75/Bobber/releases/latest/download/bobber-linux-arm64.tar.gz) | [x86_64](https://github.com/sien75/Bobber/releases/latest/download/bobber-linux-x64.tar.gz) |

[Download SHA256SUMS](https://github.com/sien75/Bobber/releases/latest/download/SHA256SUMS)

## How to use Bobber

Open **如何使用** on the [local home page](http://127.0.0.1:7500/) to copy prompts or look up commands.

### Send to your AI assistant

<details open>
<summary>Local server</summary>

**Start the server**

```text
Start Bobber on this computer and send me the home page link. If it’s already running, just send the link.
```

**Check the server**

```text
Check whether Bobber is running. If it is, show me its process ID, port and URL.
```

**Stop the server**

```text
Stop Bobber on this computer and let me know when it has stopped.
```

</details>

<details>
<summary>Projects and blueprints</summary>

**Create a project**

```text
Create and register a Bobber project in this directory. Keep existing files. Ask for a project ID if I haven’t provided one.
```

**Register an existing blueprint**

```text
Register this directory as a Bobber blueprint without changing its files. Ask for a project ID if I haven’t provided one.
```

**List projects**

```text
Show my registered Bobber projects in a table with their IDs, blueprint directories and available page links.
```

**Unregister a project**

```text
Unregister the Bobber project in this directory. Keep its blueprint, database and files. Tell me which project ID you removed.
```

</details>

<details>
<summary>Data and files</summary>

**Query and update data**

```text
Find the records in this Bobber project related to the change we discussed. Show me the current and proposed values and wait for my approval before updating them.
```

**List files**

```text
List the files and subdirectories in this Bobber project with their relative paths.
```

**Read a file**

```text
Retrieve the file I just mentioned from this Bobber project. Save a copy in the current directory and tell me where it is.
```

**Write a file**

```text
Save the file I just sent to this Bobber project under its original name. Ask before overwriting an existing file.
```

**Delete a file**

```text
Delete the file I just specified from this Bobber project. If several files have that name, show their paths and let me choose first.
```

</details>

### CLI Help

<details>
<summary><code>bobber --help</code></summary>

```text
Bobber 0.3.0 — Data and visualization for AI projects

Usage: bobber <command> [options]

Server
  up [--port 7500]               Start the local server
  down                           Stop the server
  status                         Show server status

Project
  create <id> [dir]              Create and register a project (default: cwd)
  register <id> [dir]            Register an existing blueprint (default: cwd)
  unregister <id>                Keep the blueprint and data, remove registration
  ls                             List project IDs, blueprint paths and view URLs

Data
  sql <id> <statement>           Run one statement [--params '[...]']
  file ls <id> [path]            List files
  file get <id> <path>           Write raw bytes to stdout
  file put <id> <path>           Store bytes from stdin
  file rm <id> <path>            Remove one file

Options
  -h, --help                     Show help
  -v, --version                  Show version
```

</details>

[Instructions for AI assistants](skills/bobber/SKILL.md) · [Build from source](cli/BUILD.md)
