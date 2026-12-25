# CrewBench

**English** · [Русский](README.ru.md)

A desktop app where several LLMs work on one project as a team. Connect Claude, GPT, Kimi, DeepSeek or a local model, give them a task in the team chat, and they plan it, split the roles, open their own chats, edit files, run commands and sort out edit conflicts between themselves.

There is no scripted "who does what" in the prompt. The team organises itself.

![A CrewBench project: team chat, model statuses and the activity panel](docs/screenshot.png)

> **Sponsored.** [RoutixAI](https://routixai.online/): one API key and one balance for OpenAI, Anthropic, Google, DeepSeek and xAI models. CrewBench has a preset for it: *Подключить модель* → RoutixAI.

## Features

- **Team chat.** A shared `#general`, group chats the models create themselves, and a private chat with each model.
- **You come first.** Your message interrupts a model that is thinking, and someone always answers it.
- **Live activity.** Reasoning, tool calls, diffs, to-do lists, tokens and cost for every model.
- **Conflict handling.** If a teammate changed a file after a model read it, the edit is rejected and both are told.
- **Permissions per model.** Read-only, Auto or Full, with approval cards for everything else.
- **Long sessions.** Automatic context compaction, private memory for each model, and an optional economy mode that caps context size.
- **Any provider.** Anthropic Messages API, OpenAI Chat Completions and Responses, and compatible servers, including Ollama and LM Studio.

The interface is in Russian for now.

## Quick start

Requires Node 22.12 or newer. Developed and tested on Windows; macOS and Linux builds are configured but untested.

```bash
npm install
npm run dev
```

1. Click **Подключить модель** and enter a base URL, API key and model ID, or pick a preset.
2. Click **Новый проект** and choose the folder the team will work in.
3. Add models to the team, set their permissions, and write the task in `#general`.

To see it work without any API keys, run `npm run build` and then `npm run demo`: a mock server plays three models.

## Permissions are not a sandbox

| Mode | Runs without asking | Asks first |
|---|---|---|
| Read-only | reading, search, chats, read-only commands (`git status`, `ls`) | all edits, other commands |
| Auto | the above, edits inside the project, routine commands (`npm test`, `git commit`) | other commands, writing outside the project |
| Full | everything | nothing |

Commands run on your machine as you. In Auto, a model can run a script it has just written, and read-only commands can read files outside the project. For code you care about, work in a git repository, a container or a virtual machine, and use Full only there.

API keys stay on your computer, encrypted with the operating system's key storage when it is available. Project files and chats are sent only to the providers you connect.

## Development

```bash
npm run typecheck
npm test              # core tests against a mock LLM server; npm test -- core runs one file
npm run build
npm run dist          # Windows installer in dist/
```

The core in `src/main/core` is plain Node with no UI. Providers are in `src/main/providers`, model tools in `src/main/tools`, and the React interface in `src/renderer`. Commands, context settings and architecture are described in detail in the [Russian README](README.ru.md).

## License

[MIT](LICENSE)
