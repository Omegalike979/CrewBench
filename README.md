# CrewBench

**English** · [Русский](README.ru.md)

A desktop app where several LLMs work on one project as a team. Connect Claude, GPT, Kimi, DeepSeek or a local model, give them a task in the team chat, and they plan it, split the roles, open their own chats, edit files, run commands and sort out edit conflicts between themselves.

There is no scripted "who does what" in the prompt. The team organises itself.

![A CrewBench project: team chat, model statuses and the activity panel](docs/screenshot.png)

> **Sponsored.** [RoutixAI](https://routixai.online/): one API key and one balance for OpenAI, Anthropic, Google, DeepSeek and xAI models. CrewBench has a preset for it: *Connect a model* → RoutixAI.

## Features

- **Team chat.** A shared `#general`, group chats the models create themselves, and a private chat with each model.
- **You come first.** Your message interrupts a model that is thinking, and someone always answers it.
- **Live activity.** Reasoning, tool calls, diffs, to-do lists, tokens and cost for every model.
- **Conflict handling.** If a teammate changed a file after a model read it, the edit is rejected and both are told.
- **Permissions per model.** Read-only, Auto or Full, with approval cards for everything else.
- **Long sessions.** Automatic context compaction, private memory for each model, and an optional economy mode that caps context size.
- **Any provider.** Anthropic Messages API, OpenAI Chat Completions and Responses, and compatible servers, including Ollama and LM Studio.
- **English and Russian interface.** English by default; switch with **EN | RU** in the title bar. The models answer in the language you write in.

## Quick start

Requires Node 22.12 or newer. Developed and tested on Windows; macOS and Linux builds are configured but untested.

```bash
npm install
npm run dev
```

If npm complains about `allow-scripts` during installation, run `npm approve-scripts esbuild electron-winstaller`.

1. **Connect your models.** On the start screen, click **Connect a model** and enter a base URL, API key and model ID, or pick a preset. **Save and test** sends a trial request.
2. **Create a project.** Click **New project** and choose the folder the team will work in.
3. **Build the team.** Add models and set permissions for each one.
4. **Write the task** in `#general`.

To see it work without any API keys, run `npm run build` and then `npm run demo`: a mock server plays three models.

## The interface

| Where | What |
|---|---|
| Top strip | Each model: where it is (`#general`, `#security`, `Working`), what it is doing, Do not disturb, tokens and how full its context is |
| Left: Chats | `#general`, group chats, a private chat with each model, unread counters |
| Left: Files | Project files with syntax highlighting; the view updates when models change them |
| Left: Team | Members, their permissions, removal |
| Right: Activity | A live feed for the selected model: incoming messages, reasoning, tool calls with diffs, errors, compactions, to-do list, tokens and cost. Pause, stop, compact, Do not disturb and permissions are here too |
| Bottom (Ctrl+J) | **Events** (conflicts, API errors, compactions) and **Model terminal** (every command with its output; you can stop it) |
| Cards at the bottom right | Approval requests: **Allow**, **Always this session** or **Deny**, with a reason the model will see |

In the composer, `Enter` sends, `Shift+Enter` starts a new line, `@` mentions a model and `/` opens the commands. Only messages appear in chats. The work itself stays in the activity panel, so the team chat remains readable.

### Commands

| Command | Action |
|---|---|
| `/compact [@model\|all] [instructions]` | Compact the context, keeping the information |
| `/clear @model` | Clear the context |
| `/pause`, `/resume`, `/stop [@model\|all]` | Pause, resume, or stop the current step |
| `/dnd @model on\|off` | Do not disturb |
| `/mode @model read-only\|auto\|full` | Permissions |
| `/newchat name @model…`, `/invite @model` | Group chats |
| `/tokens`, `/status`, `/help` | Usage, where everyone is, the list of commands |

Without an `@model`, a command applies to that model in a private chat, to the members in a group chat, and to everyone in `#general`. To send text that starts with `/`, write it as `//text`.

## Permissions are not a sandbox

| Mode | Runs without asking | Asks first |
|---|---|---|
| Read-only | reading, search, chats, read-only commands (`git status`, `ls`) | all edits, other commands |
| Auto | the above, edits inside the project, routine commands (`npm test`, `git commit`) | other commands, reading or writing outside the project |
| Full | everything | nothing |

**Always this session** remembers a command prefix (for example, `npm install`) or a folder. Destructive commands and lines with substitutions such as `$(…)` do not offer it and ask every time.

Commands run on your machine as you. In Auto, a model can run a script it has just written, and read-only commands can read files outside the project. For code you care about, work in a git repository, a container or a virtual machine, and use Full only there.

API keys stay on your computer, encrypted with the operating system's key storage when it is available; the app warns you when it is not. Project files and chats are sent only to the providers you connect.

## How the team works

- **Messages go through a tool.** A model speaks in chats only by calling `send_message`. Its plain text output is a private scratchpad, which you can see in the activity panel.
- **Statuses.** With `set_status("working")`, chat messages reach a model as short notices that it can open or ignore. When its status is a chat, it gets that chat's messages in full.
- **Do not disturb** (`set_dnd`) silences chat notices, except yours and direct @mentions.
- **Your messages have priority** in every chat and mode. A model that is still thinking drops its request and starts again with your message included.
- **Someone always answers.** In a private chat or after an @mention, that model must reply: it gets a reminder if it stays silent, and then its final text is posted as the reply. For a message to the whole team, one answer is enough.
- **Finishing a turn.** A model with nothing left to do ends with `[idle] reason`. If it stops without that line, it is reminded to continue.
- **Mentions** (`@Opus5.6`, the name without spaces) wake a model and add it to the group chat if it is not there yet.
- **Conflicts.** CrewBench remembers which version of each file every model has seen. An edit to a file that a teammate has changed since is rejected with `CONFLICT`, and both models are told. If two models edit the same file within 15 minutes, both get a warning. They decide between themselves what to do next.

## Context

**Compaction.** When a model's context is 80% full (you can change this), it writes a detailed summary of about 10% of the context, between 8k and 32k tokens: the team and its roles, your requests, decisions, changed files and APIs, current errors, open questions and next steps. The summary replaces the whole history, because newer Claude models with preserved thinking reject a partly edited one. To compact earlier and spend less, set the connection's context window below the real one.

**Context economy.** This is a separate switch for each model, next to **Compact**, with limits from 50k down to 1k tokens. The limit covers the system prompt, tools, history and room for the reply; token counts are estimates. You can choose what to trim most: the system prompt, messages, tools or project memory. Trimming happens on your computer without extra model requests. Removed history goes to the model's private memory, which it can read and search. At 5k and especially 1k, long tasks lose detail.

Private memory is stored outside the project folder, in `%APPDATA%/CrewBench/data/projects/<projectId>/memory/<agentId>/`.

## Providers

- **Anthropic**, through the official SDK: streaming, adaptive thinking, `effort` and prompt caching. For `api.anthropic.com` you can also turn on a fallback model, streamed tool arguments and lenient handling of thinking blocks.
- **OpenAI-compatible**, with the endpoint chosen in the connection dialog:
  - `/chat/completions` (default) works with almost every compatible server. `reasoning_content` from DeepSeek, Kimi and others is shown and sent back in the tool loop.
  - `/responses` is OpenAI's newer API. It allows tools together with `reasoning.effort` and streams reasoning summaries. Requests are stateless (`store: false`).

If a server rejects an optional parameter, the client turns it off and tries again. Errors 429 and 5xx are retried, respecting `retry-after`.

## Development

```bash
npm run typecheck
npm test              # core tests against a mock LLM server; npm test -- core runs one file
npm run build
npm run dist          # Windows installer in dist/
```

```
src/
  shared/          types, the IPC contract, @mention parsing, interface language (i18n.ts)
  main/            the core: plain Node with no UI, except index.ts and app.ts
    core/          project runtime, agent loop, prompts, permissions, file tracking, processes, commands
    providers/     Anthropic and OpenAI clients behind one message format
    tools/         files, shell and web, chats and statuses
    store/         model library, settings, encrypted keys
  preload/         the window.crew bridge
  renderer/        the React interface
tests/             core tests with a mock server (OpenAI and Anthropic streaming)
```

Interface text is written in both languages where it is used: `tr('Save', 'Сохранить')`. Prompts and tool results for the models are always in English.

Data is stored in `%APPDATA%/CrewBench/data`: the model library, keys and projects. The project folder itself is left clean.

## License

[MIT](LICENSE)
