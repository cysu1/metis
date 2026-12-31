/** Small movements that say what just changed. Rare and short; nothing here waits for them. */

const CALM = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
export const ENTER_MS = 200;

/**
 * Lets new parts of a view fade in once. The views redraw completely, often several times a
 * second; what has begun to appear continues where it was instead of starting over.
 */
export class Entrances {
	private since = new Map<string, number>();

	/** `key` names the part across redraws. */
	add<T extends HTMLElement>(el: T, key: string): T {
		const now = performance.now();
		const start = this.since.get(key) ?? now;
		this.since.set(key, start);
		if (now - start < ENTER_MS) {
			el.addClass("mt-in");
			el.setCssStyles({ animationDelay: `${Math.round(start - now)}ms` });
		} else {
			// Pictures are kept and put back on every redraw; the class would play again each time.
			el.removeClass("mt-in");
			el.setCssStyles({ animationDelay: "" });
		}
		return el;
	}
}

/** As long as the animation of .mt-word in styles.css. */
const WORD_MS = 760;
const WORD_STEP_MS = 38;
/** However long the piece that arrives, its last word begins within this time. */
const PIECE_MS = 1100;

/**
 * Lets an answer come in word by word. It arrives in whole sentences and is drawn anew each time;
 * every word remembers when it began, so none of them starts over.
 */
export class Words {
	private starts = new Map<string, number[]>();

	/** `key` names the answer across redraws. */
	add<T extends HTMLElement>(el: T, key: string): T {
		if (CALM()) return el;
		if (el.firstChild) this.run(el, key);
		else {
			// Markdown may be filled in a moment later; this still runs before anything is painted.
			const filled = new MutationObserver(() => {
				filled.disconnect();
				this.run(el, key);
			});
			filled.observe(el, { childList: true });
		}
		return el;
	}

	private run(el: HTMLElement, key: string) {
		const now = performance.now();
		const starts = this.starts.get(key) ?? [];
		this.starts.set(key, starts);
		const texts: Text[] = [];
		for (const walk = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT); walk.nextNode(); ) texts.push(walk.currentNode as Text);
		const total = texts.reduce((n, t) => n + (t.data.match(/\S+/g)?.length ?? 0), 0);
		const step = Math.min(WORD_STEP_MS, PIECE_MS / Math.max(1, total - starts.length));
		while (starts.length < total) starts.push(Math.max(now, (starts.at(-1) ?? 0) + step));
		if (!total || starts[total - 1] + WORD_MS <= now) return;
		let i = 0;
		for (const text of texts) {
			const parts = createFragment();
			for (const piece of text.data.split(/(\s+)/)) {
				if (!piece) continue;
				const start = /\S/.test(piece) ? starts[i++] : 0;
				if (start + WORD_MS <= now) parts.append(piece);
				else parts.append(createSpan({ cls: "mt-word", text: piece, attr: { style: `animation-delay: ${Math.round(start - now)}ms` } }));
			}
			text.replaceWith(parts);
		}
	}
}

/** Fast at first, then settling: for what opens, grows and gives way. */
export const SETTLE = "cubic-bezier(0.32, 0.72, 0, 1)";

/**
 * Lets a panel grow and shrink with what stands in it. It is drawn anew many times while an answer comes in;
 * only a new height starts a movement, from wherever the panel has got to.
 */
export class Height {
	private going: Animation | null = null;
	private goal = 0;

	constructor(private el: HTMLElement) {}

	/** The height as it is on screen, before the content changes. */
	get now(): number {
		return this.el.offsetHeight;
	}

	from(before: number) {
		const { el } = this;
		// This class stands above a running animation, so this is the height it will end with.
		el.addClass("mt-measure");
		const goal = el.offsetHeight;
		el.removeClass("mt-measure");
		if (this.going && goal === this.goal) return;
		this.stop();
		this.goal = goal;
		if (Math.abs(goal - before) < 2 || CALM()) return;
		const going = el.animate([{ height: `${before}px` }, { height: `${goal}px` }], { duration: 260, easing: SETTLE });
		going.onfinish = () => (this.going = null);
		this.going = going;
	}

	stop() {
		this.going?.cancel();
		this.going = null;
	}
}
