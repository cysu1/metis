<img src="docs/logo.svg" alt="Metis" width="72" height="72">

# Metis

Metis helps you learn from your own Obsidian notes. It explains what you wrote, asks you about it, tells you why an answer is wrong, and comes back to what was still shaky.

In the Greek myth, Zeus swallowed Metis, the goddess of clever thinking, and from then on she advised him from inside. This Metis advises you from inside your notes.

![Metis explaining a note](docs/ask.png)

## What it does

- **Ask.** The button at the bottom right opens Metis over whatever you are looking at. It answers from your notes, adds what they leave out, and names the note it used.
- **Quiz.** In the same box, Metis goes through ideas from the open note, or from all your notes, with you: a question, your answer, what was missing, an example, the next step. What was shaky comes first the next time.
- **Explain it yourself.** You explain a note in your own words, and Metis finds the gaps.
- **Connections.** A board shows what a topic is connected with, and why.
- **Drawings.** Metis can draw a small picture for an explanation, which you can paste into a note.
- **Fact check.** Claude checks the claims in a note on the web and gives sources (Claude only).

![A quiz in the Metis box](docs/quiz.png)

![The board of connections](docs/connections.png)

Metis never changes your notes by itself. The only files it creates are ones you ask for: an answer you insert, a drawing you paste, or an empty note from the board.

## Set up

Metis needs a model that answers. Choose one in **Settings → Metis → Model**.

### A model on your computer (default, free)

1. Install [Ollama](https://ollama.com/download) and open it.
2. In the settings of Metis, download the suggested model. It is 4 to 18 GB, depending on your memory; 16 GB of memory or more is recommended.

Your notes and questions stay on your computer.

### Claude

You need [Claude Code](https://code.claude.com/docs/en/setup) and a Claude account that includes it, such as Pro or Max. No API key is needed.

1. Install Claude Code, open the terminal, run `claude` and sign in.
2. In the settings of Metis, choose a Claude model and press **Test connection**.

Metis starts the Claude Code on your computer, and what you ask counts towards the usage limits of your plan. Metis never sees or stores your login. Anthropic decides how third-party use of a plan is counted and may change that; a local model does not depend on it.

## Privacy and network use

- **With a local model**, Metis talks only to Ollama on your own computer (`127.0.0.1:11434`). When you press the download button, Ollama fetches the model from its own servers. On macOS, Metis starts the Ollama app when it isn't running.
- **With Claude**, your question, the recent conversation, the open note and the notes that fit the question go to Anthropic through Claude Code. For quizzes and fact checks, the notes concerned go there. You choose this yourself, and nothing goes to Claude before that.
- An image that a note embeds from the web is loaded from there when Metis shows it.
- No telemetry, no ads, no account with Metis. Settings, your instructions and how your quizzes went are in the plugin's `data.json`.
- Outside your vault, Metis only checks whether Ollama and Claude Code are installed and how much memory your computer has, and starts these two programs. It reads no other files there.

By default Metis may use every note in the vault. Limit it to certain folders, or exclude some, in the settings. A single note stays out with `metis: false` in its properties.

## Good to know

- Desktop only. Metis was developed on macOS and tested on Linux. It should work on Windows, but has not been tested there.
- Models make mistakes. Check what matters.
- Metis answers in the language you ask in. The interface is in English, and some shortcuts, such as recognising "explain" or "quiz me", work best in English.
- Under **Settings → Metis → Instructions to Metis** you can write what you want to learn and how Metis should explain.
- Metis is a learning tool and no substitute for advice or help from people.

## Install by hand

Until Metis is in the community directory: download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/cysu1/metis/releases/latest) into a new folder `.obsidian/plugins/metis` in your vault, then restart Obsidian and switch Metis on under **Settings → Community plugins**. With the plugin [BRAT](https://github.com/TfTHacker/obsidian42-brat) you can instead add `cysu1/metis` as a beta plugin.

## Development

```
npm install
npm run dev     # rebuilds on every change
npm test
npm run lint
npm run build
```

To release, raise the version in `manifest.json`, `package.json` and `versions.json` and push a tag with exactly that version. The workflow builds the plugin and attaches the files to a release.

## Licence

Metis is source-available under the [PolyForm Noncommercial License 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0), © 2026 Cyril Marti. It is free to use, change and share for noncommercial purposes, and the licence and copyright notice must stay with any copy. Commercial use needs the author's permission. This is not an OSI open-source licence. Bundled third-party code keeps its own licence, see [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md). Metis is an independent project and is not made or endorsed by Obsidian, Anthropic or Ollama.
