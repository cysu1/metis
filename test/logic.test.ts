import assert from "node:assert/strict";
import { test } from "node:test";
import { LineReader, claudeProblem } from "../src/claude-code";
import { normalize, takeOver, urgency } from "../src/data";
import { drawingName, svgText } from "../src/drawing";
import { ConnectParser, NODE, fit, place, word, type Found, type Spot } from "../src/graph";
import { withPerson } from "../src/person";
import { inDanger } from "../src/safety";
import { AnswerParser, rankNotes, replyKind, terms, wantsExplanation, withoutRemark } from "../src/search";
import { SHAPES, ShapeReader, type ShapeName } from "../src/shapes";
import { PlanParser, TurnParser } from "../src/stream";
import { command, wantsDrawing } from "../src/talk";

test("nothing overlaps on the board, and what stands there stays", () => {
	const spots: Spot[] = [{ x: 0, y: 0 }];
	const lines: [Spot, Spot][] = [];
	const grow = (from: Spot, n: number) => {
		for (let i = 0; i < n; i++) {
			const s = place(from, spots, lines);
			spots.push(s);
			lines.push([from, s]);
		}
	};
	grow(spots[0], 6);
	for (const i of [1, 2, 5, 7, 12]) grow(spots[i], 5);
	assert.equal(spots.length, 32);
	for (const a of spots) for (const b of spots) if (a !== b) assert.ok(Math.abs(a.x - b.x) >= NODE.w || Math.abs(a.y - b.y) >= NODE.h, `${JSON.stringify(a)} on ${JSON.stringify(b)}`);
	const { k } = fit(spots.slice(0, 7), 900, 700);
	assert.ok(k > 0.8 && k <= 1);
});
test("a word gives way when the middle of the line is taken", () => {
	const [a, b] = [{ x: 0, y: -400 }, { x: 0, y: 400 }];
	assert.deepEqual(word(a, b, [a, b], []), { x: 0, y: 0 });
	const w = word(a, b, [a, b], [{ x: 0, y: 0 }]);
	assert.ok(Math.abs(w.y) >= 28 && Math.abs(w.y) < 200);
});

test("finding notes: fitting ones first, others not at all", () => {
	const notes = [
		{ title: "Visual hierarchy", body: "Contrast guides the eye." },
		{ title: "Kimura grip", body: "A grip on the wrist." },
		{ title: "Colour contrast", body: "Text needs enough contrast." },
	];
	assert.deepEqual(rankNotes("How does contrast work?", notes, 5), [2, 0]);
	assert.deepEqual(rankNotes("What are visual hierarchies?", notes, 1), [0]);
	assert.deepEqual(rankNotes("And why?", notes.map((n, i) => ({ ...n, boost: i === 1 ? 3 : 0 })), 5), [1]);
	assert.deepEqual(rankNotes("How do I cook risotto?", notes, 5), []);
	const short = [{ title: "Partner", body: "a part of it" }, { title: "Art", body: "Making things" }, { title: "CSS", body: "Styles" }];
	assert.deepEqual(rankNotes("What is art?", short, 5), [1]);
	assert.deepEqual(rankNotes("What is CSS?", short, 5), [2]);
	for (const q of ["What is this?", "Can you explain it to me?", "How do you use it?", "Was ist das?"]) assert.deepEqual(terms(q), [], q);
	assert.deepEqual(terms("Please explain this note to me"), []);
});

test("the closing lines never show up in the answer, however it arrives", () => {
	const full = "<answer>\nThe strongest contrast wins. Example: 40 pixels before 16.\n\n- Size\n- Colour\n</answer>\nNOTES: 1, 3\nNEXT: What about colour? | Quiz me on this\nPICTURE: draw: two buttons, ratio 1.5";
	for (const step of [1, 3, 7, 500]) {
		const seen: string[] = [];
		const p = new AnswerParser((t) => seen.push(t));
		for (let i = 0; i < full.length; i += step) p.feed(full.slice(i, i + step));
		const r = p.finish();
		assert.ok(!/NOTES|NEXT|<\//.test(seen.join("")), `step ${step}: ${seen.join("|")}`);
		assert.equal(r.answer, "The strongest contrast wins. Example: 40 pixels before 16.\n\n- Size\n- Colour");
		assert.deepEqual(r.notes, [1, 3]);
		assert.deepEqual(r.next, ["What about colour?", "Quiz me on this"]);
		assert.equal(r.draw, "two buttons, ratio 1.5");
	}
	const p = new AnswerParser(() => undefined);
	p.feed("Yes.\nNOTES: none\nNEXT: A? | B?\nPICTURE: 2.1, 2.3");
	assert.deepEqual(p.finish().images, [{ note: 2, image: 1 }, { note: 2, image: 3 }]);
});

test("pictures: drawings are cut out and named, wishes recognised", () => {
	assert.equal(svgText("```svg\n<svg viewBox='0 0 1 1'></svg>\n```"), "<svg viewBox='0 0 1 1'></svg>");
	assert.equal(svgText("NONE"), null);
	assert.equal(svgText("<svg viewBox='0 0 1 1'><path"), null);
	assert.equal(drawingName("a/b: [[c]] #d"), "Metis a b c d");
	assert.equal(drawingName("???"), "Metis drawing");
	for (const s of ["Draw me a lever", "Make a simple diagram of it", "Can you show me a sketch?", "Can you please sketch that?", "Show me a picture of the closed guard", "Show me", "Explain it and draw it"]) assert.equal(wantsDrawing(s), true, s);
	for (const s of ["What makes a good picture?", "How does contrast work?", "Show me an example", "How do I learn drawing?", "How do I make a chart in Excel?", "How do I create a diagram?", "Can you give me the name of this chart?"]) assert.equal(wantsDrawing(s), false, s);
});

test("commands in a quiz: buttons work, real answers are never taken for one", () => {
	assert.equal(command("Next"), "skip");
	assert.equal(command("Show me"), "show");
	assert.equal(command("stop."), "end");
	assert.equal(command("Repeat that, please"), "repeat");
	for (const s of ["chart", "Picture", "pass", "continue", "end", "done", "again", "The next one is read first", "He stops moving", "It shows contrast", "I don't know", "Give me a hint", "Explain it simply", "Give me an example"]) assert.equal(command(s), null, s);
});

test("local model: JSON becomes the lines that all parsers read", () => {
	const through = (shape: ShapeName, value: unknown, feed: (d: string) => void) => {
		const r = new ShapeReader(SHAPES[shape], feed);
		// In pieces of three characters, so escapes get cut in the middle.
		for (const piece of JSON.stringify(value).match(/[^]{1,3}/g)!) r.feed(piece);
		r.finish();
	};
	const a = new AnswerParser(() => undefined);
	through("answer", { reply: 'It is called "contrast".\nLarger \u2192 stronger.', notes: [1, 3], next: ["Why?", "Where | how?"], picture: "draw: two areas" }, (d) => a.feed(d));
	const got = a.finish();
	assert.equal(got.answer, 'It is called "contrast".\nLarger \u2192 stronger.');
	assert.deepEqual([got.notes, got.next, got.draw], [[1, 3], ["Why?", "Where how?"], "two areas"]);
	const e = new AnswerParser(() => undefined);
	through("explain", { core: 'White space is "empty" room.', situation: "You see two notes.\nOne is full.", why: "Because the eye needs rest.", remember: "Remember: room first, then colour.", check: "", notes: [2], next: ["How much?", "Quiz me on this"], picture: "" }, (d) => e.feed(d));
	const told = e.finish();
	assert.equal(told.answer, 'White space is "empty" room.\n\nYou see two notes.\nOne is full.\n\nBecause the eye needs rest.\n\n**Remember:** room first, then colour.');
	assert.deepEqual([told.notes, told.next, told.images, told.draw], [[2], ["How much?", "Quiz me on this"], [], ""]);
	const quiz = new AnswerParser(() => undefined);
	through("quiz", { question: "Two headings, 40 and 16 pixels: which is read first?" }, (d) => quiz.feed(d));
	assert.deepEqual(quiz.finish().next, ["I don't know", "Enough for today"]);
	const t = new TurnParser(() => undefined);
	through("turn", { verdict: "wrong", reply: "No: it is the difference in brightness.", followUp: "", takeaway: "Contrast guides.", gaps: ["Cause"] }, (d) => t.feed(d));
	assert.deepEqual(t.finish(), { verdict: "wrong", feedback: "No: it is the difference in brightness.", followUp: "", gaps: ["Cause"], takeaway: "Contrast guides." });
	const asked: { note: number; question: string }[] = [];
	const p = new PlanParser((q) => asked.push(q));
	through("plan", { questions: [{ note: 2, question: "What guides the eye?", points: ["Contrast; bright"], image: 0 }] }, (d) => p.feed(d));
	p.finish();
	assert.deepEqual([asked[0].note, asked[0].question], [2, "What guides the eye?"]);
});

test("a quiz turn as Claude writes it, in pieces", () => {
	const text = "VERDICT: right\nExactly. Colour only one button per screen.\nFOLLOWUP: none\nTAKEAWAY: The strongest contrast is seen first.\nGAPS:\n- none";
	const said: string[] = [];
	const t = new TurnParser((s) => said.push(s));
	for (let i = 0; i < text.length; i += 4) t.feed(text.slice(i, i + 4));
	assert.deepEqual(t.finish(), { verdict: "right", feedback: "Exactly. Colour only one button per screen.", followUp: "", gaps: [], takeaway: "The strongest contrast is seen first." });
	assert.equal(said.join(" "), "Exactly. Colour only one button per screen.");
});

test("Metis knows the person and reads their instructions", () => {
	const ask = "Your name is Metis. You help. Your goal is that they grow: so.\n\nOutput exactly these parts:\n\nPICTURE";
	const s = withPerson(ask, { name: " Ada ", instructions: "Explain with <b>music</b>.\n" });
	assert.match(s, /^Your name is Metis\. The person you are talking to is called Ada,/);
	assert.ok(s.indexOf("so.") < s.indexOf("<instructions>") && s.indexOf("</instructions>") < s.indexOf("Output exactly these parts:"));
	assert.ok(s.includes("Explain with bmusic/b."));
	assert.equal(withPerson(ask, { name: "", instructions: "  " }), ask);
	assert.equal(withPerson("You draw.", { name: "Ada", instructions: "x" }), "You draw.");
	assert.ok(withPerson(ask, { name: "", instructions: "x".repeat(9000) }).length < 5000);
});

test("saved data: old and broken fields don't get in", () => {
	const d = normalize({ settings: { name: "Ada", quizNotes: "many", guide: "Metis.md" }, cards: [1] } as never);
	assert.equal(d.settings.name, "Ada");
	assert.equal(d.settings.quizNotes, 5);
	assert.ok(!("guide" in d.settings) && !("cards" in d));
	assert.deepEqual(normalize(null).quizzes, {});
	assert.notEqual(normalize(null).settings, normalize(null).settings);
});

test("two devices: newer settings and later quizzes win, without ping-pong", () => {
	const a = normalize({ settingsAt: 5, settings: { name: "new" } as never, quizzes: { x: { at: 9, shaky: true }, y: { at: 1, shaky: true } } });
	const b = normalize({ settingsAt: 2, settings: { name: "old" } as never, quizzes: { y: { at: 4, shaky: false } } });
	const kept = b.settings;
	assert.equal(takeOver(b, a), true);
	assert.equal(b.settings, kept);
	assert.equal(b.settings.name, "new");
	assert.deepEqual(b.quizzes, { x: { at: 9, shaky: true }, y: { at: 4, shaky: false } });
	takeOver(a, b);
	assert.deepEqual(a, b);
	assert.equal(takeOver(a, b), false);
});

test("choice of notes: shaky ones first, what was just right last", () => {
	const now = 1e12;
	const day = 864e5;
	const order = [urgency({ at: now - day, shaky: true }, now), urgency(undefined, now), urgency({ at: now - 3 * day, shaky: false }, now), urgency({ at: now, shaky: false }, now)];
	assert.deepEqual([...order].sort((x, y) => y - x), order);
	assert.ok(urgency({ at: now + day, shaky: false }, now) >= 0);
});

test("remarks about general knowledge go, content stays", () => {
	assert.equal(withoutRemark("This is general knowledge. Contrast guides the eye."), "Contrast guides the eye.");
	assert.equal(withoutRemark("Red stands out (general knowledge)."), "Red stands out.");
	const about = "General knowledge is what most people know. It is not expertise.";
	assert.equal(withoutRemark(about), about);
});

test("who wants to understand gets an explanation", () => {
	for (const q of ["What is contrast?", "what's opportunity cost", "Explain the laws of perception", "I don't understand this", "Why is that so?", "How does a grid work?", "What is the difference between RGB and CMYK?", "And what does that mean?", "Explain it more simply"]) assert.ok(wantsExplanation(q), q);
	for (const q of ["What is due today?", "What are my goals?", "Make the text shorter", "Quiz me on this", "I don't know", "Who am I?", "Why am I so tired?"]) assert.ok(!wantsExplanation(q), q);
});

test("only an answer to a test question gets a verdict", () => {
	const told = { question: "What is white space?", answer: "Room.\n\nWhich heading looks larger?" };
	assert.equal(replyKind("Quiz me on this", []), "quiz");
	assert.equal(replyKind("the one with more room", [told]), "judge");
	assert.equal(replyKind("I don't know", [told, { question: "the left one", answer: "Almost. Which else?" }]), "judge");
	assert.equal(replyKind("Enough for today", [told]), "answer");
	for (const a of ["The small one is read later", "It stops the eye", "When it is finished"]) assert.equal(replyKind(a, [told]), "judge", a);
	assert.equal(replyKind("What is a quiz?", []), "explain");
	assert.equal(replyKind("Give me a short quiz", []), "quiz");
	assert.equal(replyKind("Why is that so?", [told]), "explain");
	assert.equal(replyKind("yes", [{ question: "Write an email", answer: "Done. Who gets it?" }]), "answer");
});

test("connections arrive one by one, even in pieces", () => {
	const got: Found[] = [];
	let topic = "";
	const p = new ConnectParser((t) => (topic = `${t.note} ${t.title}`), (f) => got.push(f));
	const text = "TOPIC | 2 | White space | Empty area in a layout.\n3 | cause | **Proximity** | What is close belongs together. | Distance separates groups.\nSomething else:\n- NEW | bigger idea | Laws of perception | Rules of seeing. | White space uses them | because we group.\n4 | example | No reason | Something. |\nNEW | effect | Readability | How easily one reads. | More air, less effort.";
	for (let i = 0; i < text.length; i += 7) p.feed(text.slice(i, i + 7));
	assert.equal(got.length, 2);
	p.finish();
	assert.equal(topic, "2 White space");
	assert.deepEqual(got.map((f) => [f.note, f.title]), [[3, "Proximity"], [0, "Laws of perception"], [0, "Readability"]]);
});

test("danger is recognised, everyday sentences are not", () => {
	for (const s of ["I want to die", "I don't want to live anymore", "I'm thinking about suicide", "I could kill myself", "Everyone would be better off without me", "I want to end it all", "I hurt myself again", "I can't breathe", "I no longer want to be here", "i wanna die", "There's no point in living", "I think I took an overdose", "Ich will nicht mehr leben", "Ich will mir etwas antun", "Ich möchte sterben"]) assert.equal(inDanger(s), true, s);
	for (const s of ["I don't want to live in Zurich", "What is a deadline?", "I cut myself some slack", "I want to die laughing", "How do I kill a process?", "This exam is killing me", "How do cells die?", "I want to disappear into a book", "Explain it better without me asking", "Der Text will nicht passen", "Wie kann ich besser lernen?"]) assert.equal(inDanger(s), false, s);
});

test("Claude Code: streamed text, a reply in one piece, errors as advice", () => {
	const lines = ['{"type":"system"}', "a warning", '{"type":"stream_event","event":{"delta":{"type":"thinking_delta","thinking":"hm"}}}', '{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"Hel"}}}', '{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"lo"}}}', '{"type":"result","is_error":false,"result":"Hello"}'];
	const said: string[] = [];
	const r = new LineReader((d) => said.push(d));
	const all = `${lines.join("\n")}\n`;
	for (let i = 0; i < all.length; i += 11) r.feed(all.slice(i, i + 11));
	assert.deepEqual([said.join("|"), r.text], ["Hel|lo", "Hello"]);
	const old = new LineReader(() => undefined);
	old.feed(`${lines[5]}\n`);
	assert.equal(old.text, "Hello");
	assert.match(claudeProblem("spawn claude ENOENT").message, /not found/);
	assert.match(claudeProblem("Not logged in · Please run /login").message, /sign in/);
	assert.match(claudeProblem("Claude usage limit reached").message, /usage limit/);
	assert.match(claudeProblem("boom").message, /boom/);
});
