<p align="center"><img src="docs/logo.svg" alt="" width="64" height="64"></p>

<h1 align="center">Metis</h1>

<p align="center"><b>You wrote it down. Now understand it.</b></p>

<p align="center">
  <a href="https://metis-learn.framer.website/"><b>Website</b></a> &nbsp;·&nbsp;
  <a href="https://community.obsidian.md/plugins/metis"><b>Install for Obsidian</b></a> &nbsp;·&nbsp;
  <a href="#use-cases">Use cases</a> &nbsp;·&nbsp;
  <a href="#models">Models</a> &nbsp;·&nbsp;
  <a href="#questions">Questions</a>
</p>

<br>

**Metis helps you understand ideas better and actually learn them.** It lives in [Obsidian](https://obsidian.md), the app for your notes, and is made for students and anyone who loves to learn.

Writing something down is not the same as understanding it. Metis takes the notes you already have and helps you think them through.

Open a note and ask. Metis explains the idea in simple words, draws what is hard to picture, then asks you questions until you can explain it yourself. What you find hard comes back later, until it stays.

<p align="center"><img src="docs/demo/film.webp" alt="Metis in Obsidian answers a question about a note, draws the answer, shows how ideas connect and asks questions back." width="100%"></p>

<p align="center"><sub>Demo: real interface, answers written in advance, waiting times shortened. This applies to this video and the five under Use cases.</sub></p>

## Use cases

### Ask

**You wrote it down, but do you understand it?** Ask Metis about your note. It explains the idea in simple words, with an example you can picture, and names the note it used.

<p align="center"><img src="docs/demo/ask.webp" alt="A note about entropy is open. Metis explains what it means with a tidy and a messy desk." width="100%"></p>

### Explore

**Where does this idea lead?** See what it is connected with: your own notes, and ideas you don't have yet. Click one to see why they belong together.

<p align="center"><img src="docs/demo/explore.webp" alt="A board around the topic habit loop. A click on willpower explains how the two belong together." width="100%"></p>

### Visualize

**Some things are hard to put into words.** Let Metis draw them. Drawings can move, and you can copy them into your note.

<p align="center"><img src="docs/demo/visualize.webp" alt="Metis draws an ambulance with its sound waves, packed in front and stretched behind, as a moving picture." width="100%"></p>

### Write

**Only rough notes?** Ask for clear sentences, and put them into your note with one click.

<p align="center"><img src="docs/demo/write.webp" alt="Metis turns rough notes about spaced repetition into clear sentences and inserts them into the note." width="100%"></p>

### Practice

**Do you really know it?** Metis asks you, shows what was missing and lets you try again. Or you explain a note in your own words, and Metis finds the gaps.

<p align="center"><img src="docs/demo/practice.webp" alt="Metis asks when to repeat something, corrects the answer, asks again and keeps the idea in one sentence." width="100%"></p>

With Claude, Metis can also check the claims in a note on the web and give sources.

## Models

Works with open-source and closed models. Click the name of the model in Metis to change who answers.

<p align="center"><img src="docs/demo/models.webp" alt="The model in Metis is switched from Claude Opus to Qwen 3.5, which then explains a note about inflation." width="100%"></p>

<p align="center"><sub>Real answer by qwen3.5:4b on a local computer, waiting time shortened.</sub></p>

| | Models | What it costs | Where your notes go |
| --- | --- | --- | --- |
| **Open source** | Gemma, Qwen, Mistral and others | Free | They stay on your computer |
| **Closed** | Claude Opus, Sonnet, Haiku | Needs a paid Claude plan | Your question and the matching notes go to Anthropic |

## Installation

### 1. Add it to Obsidian

Open [Metis in the Obsidian directory](https://community.obsidian.md/plugins/metis), click **Add to Obsidian**, install it and switch it on.

<details>
<summary>Install by hand</summary>
<br>

Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/cysu1/metis/releases/latest) into a new folder `.obsidian/plugins/metis` in your vault, then restart Obsidian and switch Metis on under **Settings → Community plugins**. With the plugin [BRAT](https://github.com/TfTHacker/obsidian42-brat) you can instead add `cysu1/metis` as a beta plugin.

</details>

### 2. Choose a model

Choose one in **Settings → Metis → Model**.

**Open source, free.** Install [Ollama](https://ollama.com/download) and open it. In the settings of Metis, download the suggested model. It is 4 to 18 GB, depending on your memory; 16 GB of memory or more is recommended.

**Claude, paid plan.** Install [Claude Code](https://code.claude.com/docs/en/setup), open the terminal, run `claude` and sign in with an account that includes it, such as Pro or Max. In the settings of Metis, choose a Claude model and press **Test connection**. No API key is needed.

Metis starts the Claude Code on your computer, and what you ask counts towards the usage limits of your plan. Metis never sees or stores your login. Anthropic decides how third-party use of a plan is counted and may change that; a local model does not depend on it.

### 3. Ask your first question

Open a note, click the Metis button at the bottom right and ask: **Quiz me on this note.**

## Questions

**Can Metis be wrong?**<br>
Yes, like every AI. Each answer names the note it used, so you can check it there. Drawings carry a reminder too.

**Why should I use Metis?**<br>
A chatbot starts from zero. Metis starts from what you wrote. It also asks you questions back, so you do the thinking and remember more.

**Does Metis change my notes?**<br>
Never by itself. The only files it creates are ones you ask for: an answer you insert, a drawing you paste, or an empty note from the board.

**Where does the name Metis come from?**<br>
Metis is the Greek goddess of clever thinking. In the myth, Zeus swallowed her, and from then on she advised him from within. This Metis advises you from within your notes.

## Privacy and network use

- **With a local model**, Metis talks only to Ollama on your own computer (`127.0.0.1:11434`). When you press the download button, Ollama fetches the model from its own servers. On macOS, Metis starts the Ollama app when it isn't running.
- **With Claude**, your question, the recent conversation, the open note and the notes that fit the question go to Anthropic through Claude Code. For quizzes and fact checks, the notes concerned go there. You choose this yourself, and nothing goes to Claude before that.
- An image that a note embeds from the web is loaded from there when Metis shows it.
- No telemetry, no ads, no account with Metis. Settings, your instructions and how your quizzes went are in the plugin's `data.json`.
- Outside your vault, Metis only checks whether Ollama and Claude Code are installed and how much memory your computer has, and starts these two programs. It reads no other files there.

By default Metis may use every note in the vault. Limit it to certain folders, or exclude some, in the settings. A single note stays out with `metis: false` in its properties.

## Good to know

- Desktop only. Metis was developed on macOS and tested on Linux. It should work on Windows, but has not been tested there.
- Metis answers in the language you ask in. The interface is in English, and some shortcuts, such as recognising "explain" or "quiz me", work best in English.
- Under **Settings → Metis → Instructions to Metis** you can write what you want to learn and how Metis should explain.
- Metis is a learning tool and no substitute for advice or help from people.

## Development

```
npm install
npm run dev     # rebuilds on every change
npm test
npm run lint
npm run build
```

To release, raise the version in `manifest.json`, `package.json` and `versions.json` and push a tag with exactly that version. The workflow builds the plugin and attaches the files to a release.

## Why it exists

I created Metis to help me understand the notes I wrote, and to give me a wider way of thinking about the concepts and ideas I want to learn.

It's a small project, and it was never about making money. I share it so it can help other people understand too. The code is here to read: open it in Claude Code and make it work the way you like.

## Pictures

The pictures in the opening animation are public domain or CC0: [Earth](https://images.nasa.gov/details/as17-148-22727) by NASA and an [Athenian tetradrachm](https://clevelandart.org/art/1920.267.b) from the Cleveland Museum of Art.

## Licence

Metis is source-available under the [PolyForm Noncommercial License 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0), © 2026 Cyril Marti. It is free to use, change and share for noncommercial purposes, and the licence and copyright notice must stay with any copy. Commercial use needs the author's permission. This is not an OSI open-source licence. Bundled third-party code keeps its own licence, see [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md). Metis is an independent project and is not made or endorsed by Obsidian, Anthropic or Ollama.
