/**
 * The form of Metis: three closed lines in space that flow into each other where they touch.
 * A WebGL shader walks along each line of sight to the nearest line (distance fields), so near and
 * far, thick and thin come from real depth. Falls back to plain lines without WebGL.
 *
 * Three effects: depth (what is far gets thinner and darker), a colour that runs from deep to bright
 * accent, and a brighter spot travelling along each line. Nothing glows: outside the lines it is empty.
 *
 * It first shows flat, as the drawn form, then unfolds into space; the effects arrive with the depth.
 */

/** idle: nobody's turn. listen: the person speaks. think: Claude works. speak: Claude's voice. */
export type OrbState = "idle" | "listen" | "think" | "speak";

export interface Reading {
	/** Loudness, 0–1. */
	level: number;
	/** 16 frequency bands from low to high, 0–1 each. */
	bands: Float32Array;
}

/** As many bands as the shader reads. */
const BANDS = 16;

/** The look, tuned by hand. */
const LOOK = { size: 0.85, react: 0.6, tempo: 0.35, lag: 0.5, line: 0.08, web: 0.4, flow: 0.65 };
/** Each line at rest: centre in space, radius, the direction it is tilted towards and by how much. */
const LINES = [
	[-0.2, -0.16, 0.1, 0.74, 0.35, 0.95],
	[0.2, -0.1, -0.12, 0.8, 2.45, 0.8],
	[0, 0.2, 0.06, 0.78, 4.4, 1.05],
];
/** Thinking: three equal circles around one centre, tilted like a gyroscope. Seen from the front they are the rosette of the icon. */
const GATHERED = { radius: 0.98, tilt: 0.98 };
/** The same lines lying flat: centre and radius. */
const FLAT = [
	[-0.36, -0.46, 0.56],
	[0.4, -0.2, 0.7],
	[-0.12, 0.42, 0.68],
];
/** Thinking, flat: three ellipses, the rosette of the icon. */
const ROSETTE = { radius: 0.8, bend: 0.3 };
/** Seconds: flat when it appears, flat when thinking begins, folding down, unfolding. */
const UNFOLD = { appear: 1.1, think: 0.7, down: 0.5, up: 1.8 };
/** Distance of the eye, in the same units. Closer means stronger perspective. */
const EYE = 4.6;
/** Radius of the ball that holds everything. */
const REACH = 1.55;
const N = LINES.length;
const TAU = Math.PI * 2;
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

const VERTEX = "attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}";
const FRAGMENT = `precision highp float;
uniform vec2 mid;uniform float scale,th,web,fine,live;
uniform vec3 deep,col,light;
uniform vec4 pos[${N}];uniform mat3 dir[${N}];uniform vec4 lo[${N}];uniform vec2 hi[${N}];uniform vec2 spark[${N}];
// Left behind by dist: direction along the ring, offset from the line, and the plain distance.
vec2 e0;vec3 off0;float raw0;
// Distance to a circle in space whose radius is bent by three waves running along it.
float dist(vec3 p,vec4 c,mat3 m,vec4 l,vec2 h){
  vec3 q=(p-c.xyz)*m;float r=max(length(q.xy),1e-3);vec2 e=q.xy/r;e0=e;
  vec2 e2=vec2(e.x*e.x-e.y*e.y,2.*e.x*e.y),e3=vec2(e2.x*e.x-e2.y*e.y,e2.x*e.y+e2.y*e.x);
  vec2 e5=vec2(e2.x*e3.x-e2.y*e3.y,e2.x*e3.y+e2.y*e3.x);
  float R=c.w*(1.+dot(l.xy,e2)+dot(l.zw,e3)+dot(h,e5));
  float D=c.w*(2.*(l.y*e2.x-l.x*e2.y)+3.*(l.w*e3.x-l.z*e3.y)+5.*(h.y*e5.x-h.x*e5.y));
  raw0=length(vec2(r-R,q.z));off0=m*vec3(e*(r-R),q.z);
  float k=D/max(r,.3*c.w);return length(vec2((r-R)/sqrt(1.+k*k),q.z))-th;
}
float d[${N}];
float map(vec3 p){
  float m=1e5;
  for(int i=0;i<${N};i++){d[i]=dist(p,pos[i],dir[i],lo[i],hi[i]);m=min(m,d[i]);}
  // Where two lines come close, the corners of the crossing are filled with an arc.
  for(int i=0;i<${N};i++)for(int j=0;j<${N};j++)if(j>i){
    vec2 u=max(vec2(web-d[i],web-d[j]),0.);
    m=min(m,max(web,min(d[i],d[j]))-length(u));
  }
  return m;
}
void main(){
  vec2 s=vec2(gl_FragCoord.x-mid.x,gl_FragCoord.y-mid.y)/scale;
  vec3 eye=vec3(0.,0.,${EYE.toFixed(2)}),ray=normalize(vec3(s,-${EYE.toFixed(2)}));
  float b=dot(eye,ray),in2=b*b-dot(eye,eye)+${(REACH * REACH).toFixed(4)};
  if(in2<=0.){gl_FragColor=vec4(0.);return;}
  float t=-b-sqrt(in2),end=-b+sqrt(in2),px=1./(scale*${EYE.toFixed(2)});
  // Closest approach to a line, in pixels.
  float best=1e5,at=t;
  for(int i=0;i<72;i++){
    float m=map(eye+ray*t),q=m/(px*t);
    if(q<best){best=q;at=t;}
    if(q<.02||t>end)break;
    t+=max(m*.8,px*t*.4);
  }
  float k=1.-smoothstep(.05,1.,best);
  vec3 p=eye+ray*at;float ahead=clamp(p.z*.5+.5,0.,1.);
  // Light and the travelling point, blended between the lines where they flow into each other.
  float lit=0.,sum=0.;vec3 n=vec3(0.);
  for(int i=0;i<${N};i++){
    float w=exp(-max(dist(p,pos[i],dir[i],lo[i],hi[i]),0.)*24.);
    float c=max(dot(e0,spark[i]),0.);c*=c;c*=c;c*=c;c*=c;
    lit+=w*c*c;sum+=w;n+=w*off0/max(raw0,1e-4);
  }
  lit*=live/max(sum,1e-3);n=normalize(n+vec3(0.,0.,1e-3));
  float shine=smoothstep(.55,1.,dot(n,normalize(vec3(-.4,.55,.8))))*fine;
  vec3 c=mix(deep,col,smoothstep(.0,.5,ahead));c=mix(c,light,smoothstep(.55,1.,ahead)*.6);
  c=mix(c,light,clamp(shine*.6+lit*.9,0.,1.));
  k*=mix(.36,1.,smoothstep(.05,.6,ahead));
  gl_FragColor=vec4(c*k,k);
}`;

type Vec = [number, number, number];
/** Three directions at right angles, as columns. */
type Frame = [Vec, Vec, Vec];
const turn = ([x, y, z]: Vec, yaw: number, pitch: number): Vec => {
	const X = x * Math.cos(yaw) + z * Math.sin(yaw);
	const Z = z * Math.cos(yaw) - x * Math.sin(yaw);
	return [X, y * Math.cos(pitch) - Z * Math.sin(pitch), y * Math.sin(pitch) + Z * Math.cos(pitch)];
};
/** The plane of a line, tilted by `tilt` around the axis that points towards `axis`. */
function tilted(axis: number, tilt: number): Frame {
	const [c, s] = [Math.cos(axis), Math.sin(axis)];
	const [C, S] = [Math.cos(tilt), Math.sin(tilt)];
	return [
		[c, s, 0],
		[-s * C, c * C, S],
		[s * S, -c * S, C],
	];
}

export class VoiceOrb {
	/** Moved between renders rather than rebuilt, so the motion never restarts. */
	readonly el: HTMLElement;
	private canvas: HTMLCanvasElement;
	private gl: WebGLRenderingContext | null;
	private flat: CanvasRenderingContext2D | null = null;
	private uniforms: Record<string, WebGLUniformLocation | null> = {};
	private frame = 0;
	private last = 0;
	private state: OrbState = "idle";
	private readonly still = window.matchMedia("(prefers-reduced-motion: reduce)");

	private weight: Record<OrbState, number> = { idle: 1, listen: 0, think: 0, speak: 0 };
	private bands = new Float32Array(BANDS);
	private wanted = new Float32Array(BANDS);
	/** Four per line, each following another frequency band. */
	private muscles = new Float32Array(N * 4);
	private level = 0;
	private energy = 0;
	private gathered = 0;
	private flow = 0;
	private spin = 0;
	/** The part of the view it stands in. */
	private place = "";
	/** Turning in space. */
	private yaw = 0;
	/** 0 is flat, 1 is in space. */
	private unfolded = 0;
	/** Seconds it still stays flat. */
	private rest = UNFOLD.appear;
	private time = 0;

	/**
	 * `read` gives the sound of the current state's voice: null when there is none to measure,
	 * "unknown" when somebody is audible but the sound can't be read (macOS `say`).
	 */
	constructor(private read: () => Reading | "unknown" | null) {
		this.el = createDiv({ cls: "mt-orb", attr: { "aria-hidden": "true" } });
		this.canvas = this.el.createEl("canvas");
		this.gl = this.setup();
		// A canvas that ever had a WebGL context can't give a 2D one.
		if (!this.gl) {
			this.canvas.remove();
			this.canvas = this.el.createEl("canvas");
			this.flat = this.canvas.getContext("2d");
		}
		this.last = performance.now();
		this.frame = window.requestAnimationFrame(this.tick);
	}

	private known = new Map<string, number[]>();
	/** Any CSS colour (the accent arrives as oklch) as red, green, blue from 0 to 1. */
	private rgb(color: string): number[] {
		const known = this.known.get(color);
		if (known) return known;
		const pixel = createEl("canvas", { attr: { width: "1", height: "1" } }).getContext("2d");
		if (!pixel) return [0.5, 0.5, 0.5];
		pixel.fillStyle = color;
		pixel.fillRect(0, 0, 1, 1);
		const parts = [...pixel.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => v / 255);
		if (this.known.size > 20) this.known.clear();
		this.known.set(color, parts);
		return parts;
	}

	set(state: OrbState) {
		if (state === "think" && this.state !== "think") this.rest = UNFOLD.think;
		this.state = state;
	}

	/** Stands still while nobody can see it, e.g. in a closed panel. */
	hold() {
		window.cancelAnimationFrame(this.frame);
		this.frame = 0;
	}
	resume() {
		if (this.frame) return;
		this.last = performance.now();
		this.frame = window.requestAnimationFrame(this.tick);
	}

	close() {
		window.cancelAnimationFrame(this.frame);
		// Browsers allow only a few WebGL contexts; give this one back now.
		this.gl?.getExtension("WEBGL_lose_context")?.loseContext();
		this.gl = null;
		this.flat = null;
		this.el.remove();
	}

	private setup(): WebGLRenderingContext | null {
		const gl = this.canvas.getContext("webgl", { alpha: true, antialias: false });
		if (!gl) return null;
		const program = gl.createProgram();
		for (const [type, source] of [
			[gl.VERTEX_SHADER, VERTEX],
			[gl.FRAGMENT_SHADER, FRAGMENT],
		] as const) {
			const shader = gl.createShader(type)!;
			gl.shaderSource(shader, source);
			gl.compileShader(shader);
			gl.attachShader(program, shader);
		}
		gl.bindAttribLocation(program, 0, "a");
		gl.linkProgram(program);
		if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
			console.error("Metis: Animation", gl.getProgramInfoLog(program));
			return null;
		}
		gl.useProgram(program);
		gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
		for (const name of ["mid", "scale", "th", "web", "fine", "live", "deep", "col", "light", "pos", "dir", "lo", "hi", "spark"]) this.uniforms[name] = gl.getUniformLocation(program, name);
		return gl;
	}

	private tick = (now: number) => {
		this.frame = window.requestAnimationFrame(this.tick);
		const dt = clamp((now - this.last) / 1000, 0, 0.05);
		this.last = now;
		this.arrive();
		const width = this.canvas.clientWidth;
		const height = this.canvas.clientHeight;
		// Not on screen, e.g. another tab is in front.
		if (!width || !height) return;
		// With reduced motion only the change of state shows, not the voice.
		if (this.still.matches) this.listen(null, dt);
		else this.listen(this.read(), dt);
		this.draw(width, height, this.still.matches ? 0 : dt);
	};

	/** Put into another part of the view, it fades in there. It never crosses what stands in between. */
	private arrive() {
		const { el } = this;
		if (!el.clientWidth || !el.clientHeight) return;
		const place = el.parentElement?.classList[0] ?? "";
		if (place === this.place) return;
		this.place = place;
		el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: "ease-out" });
	}

	/** Takes over the current sound: quickly up, slowly down, the way speech feels. */
	private listen(reading: Reading | "unknown" | null, dt: number) {
		let level = 0;
		if (reading === "unknown") {
			const t = performance.now() / 1000;
			level = clamp((Math.sin(t * 0.95) + 0.75) * 3, 0, 1) * (0.25 + 0.6 * (0.5 + 0.5 * Math.sin(t * 24 + 1.6 * Math.sin(t * 3.1))));
			for (let i = 0; i < BANDS; i++) this.wanted[i] = level * (0.5 + 0.5 * Math.sin(t * (2 + (i % 5)) + i * 1.7));
		} else if (reading) {
			level = reading.level;
			this.wanted.set(reading.bands);
		} else this.wanted.fill(0);

		const up = 1 - Math.exp(-dt * 32);
		const down = 1 - Math.exp(-dt * (22 - 19 * LOOK.lag));
		this.level += (level - this.level) * (level > this.level ? up : down);
		for (let i = 0; i < BANDS; i++) this.bands[i] += (this.wanted[i] - this.bands[i]) * (this.wanted[i] > this.bands[i] ? up : down);
		for (const k of Object.keys(this.weight) as OrbState[]) this.weight[k] += ((k === this.state ? 1 : 0) - this.weight[k]) * (1 - Math.exp(-dt * 6));
		this.gathered += ((this.state === "think" ? 1 : 0) - this.gathered) * (1 - Math.exp(-dt * 2.4));
	}

	private draw(width: number, height: number, dt: number) {
		const dpr = Math.min(2, window.devicePixelRatio || 1);
		const w = Math.round(width * dpr);
		const h = Math.round(height * dpr);
		if (this.canvas.width !== w || this.canvas.height !== h) Object.assign(this.canvas, { width: w, height: h });

		const { weight, muscles, bands } = this;
		this.time += dt;
		const voice = weight.speak + 0.75 * weight.listen;
		for (let i = 0; i < muscles.length; i++) {
			const v = voice * bands[(i * 7 + 1) % BANDS] + weight.idle * 0.08 * (1 + Math.sin(this.time * 0.8 + i * 2.3));
			muscles[i] += (v - muscles[i]) * (1 - Math.exp(-dt * (v > muscles[i] ? 5 : (1.6 + ((i * 5) % 7) * 0.25) * (1.5 - LOOK.lag))));
		}
		// Energy builds up while somebody talks and fades slowly: more talk, more flow.
		const drive = Math.min(1, this.level * 1.7) * voice;
		this.energy += (drive - this.energy) * (1 - Math.exp(-dt * (drive > this.energy ? 1.8 : 0.7)));
		const E = this.energy * LOOK.flow * 1.6;
		this.flow += dt * (0.3 + 1.3 * E) * (0.5 + LOOK.tempo);
		// Thinking: the loose lines gather around one centre and turn as a rosette.
		const T = this.gathered * this.gathered * (3 - 2 * this.gathered);
		const mix = (a: number, b: number) => a + (b - a) * T;
		this.spin += dt * this.gathered * (0.25 + 0.7 * LOOK.tempo);

		// First flat, then into space. Without motion it stands in space, at an angle that shows the depth.
		if (this.still.matches) {
			this.unfolded = 1;
			this.yaw = 0.5;
		} else if (this.rest > 0) {
			this.unfolded = Math.max(0, this.unfolded - dt / UNFOLD.down);
			this.yaw *= Math.exp(-dt * 9);
			if (!this.unfolded) this.rest -= dt;
		} else this.unfolded = Math.min(1, this.unfolded + dt / UNFOLD.up);
		const D = this.unfolded ** 3 * (this.unfolded * (this.unfolded * 6 - 15) + 10);
		const deep = (flat: number, space: number) => flat + (space - flat) * D;
		if (this.rest <= 0) this.yaw += dt * D * (0.32 + 0.45 * this.gathered + 0.7 * E);
		// A full turn looks like none, so folding never has to unwind more than half of one.
		if (this.yaw > Math.PI) this.yaw -= TAU;
		const pitch = D * (0.3 + 0.28 * Math.sin(this.time * 0.37));

		const breath = 1 + 0.015 * Math.sin(this.time * 1.3) - 0.07 * weight.listen - 0.04 * weight.think;
		const R = Math.min(w, h) * (0.17 + 0.15 * LOOK.size) * breath;
		const S = R * 1.02;
		const pos: number[] = [];
		const dir: number[] = [];
		const lo: number[] = [];
		const hi: number[] = [];
		const spark: number[] = [];
		LINES.forEach(([sx, sy, sz, sr, axis, tilt], i) => {
			const [x, y, z, r] = [deep(FLAT[i][0], sx), deep(FLAT[i][1], sy), sz * D, deep(FLAT[i][2], sr)];
			const [a, b, c, d] = [0, 1, 2, 3].map((k) => muscles[i * 4 + k] * LOOK.react * 1.5);
			const way = i % 2 ? -1 : 1;
			const out = (1 - 0.14 * weight.listen - 0.12 * E) * (1 - T);
			const go = (0.04 + 0.06 * E) * (1 - T);
			const centre = turn(
				[
					x * out + go * Math.sin(this.flow * (0.8 + i * 0.13) * way + i * 2.1) + 0.05 * (a - b) * (1 - T),
					y * out + go * Math.cos(this.flow * (0.67 + i * 0.17) + i * 3.3) + 0.05 * (c - d) * (1 - T),
					z * out + D * go * Math.sin(this.flow * (0.59 + i * 0.11) + i * 1.3),
				],
				this.yaw,
				pitch,
			);
			pos.push(...centre, mix(r * (1 + 0.05 * (b - a)), deep(ROSETTE.radius, GATHERED.radius)));
			for (const v of tilted(mix(axis, (i * TAU) / N + this.spin), D * mix(tilt + 0.12 * Math.sin(this.flow * 0.5 + i * 2), GATHERED.tilt))) dir.push(...turn(v, this.yaw, pitch));
			const A = 0.05 + 0.09 * c + 0.05 * E;
			const B = (0.03 + 0.07 * d + 0.03 * E) * (1 - T);
			const C = (0.04 * b + 0.012 * E) * (1 - T);
			const q = this.flow * 0.7 * way + i * 1.9;
			const e = (1 - D) * ROSETTE.bend + 0.035 * Math.sin(this.time * 1.5 + (i * TAU) / N);
			lo.push(mix(A * Math.cos(q), e), mix(A * Math.sin(q), 0), B * Math.cos(-q * 1.6), B * Math.sin(-q * 1.6));
			hi.push(C * Math.cos(q * 1.8), C * Math.sin(q * 1.8));
			const run = way * this.time * (0.9 + 0.17 * i) + i * 2.4;
			spark.push(Math.cos(run), Math.sin(run));
		});
		// Half the width of a line. Small, it must stay visible; large, it is thick enough to catch the light.
		const thick = Math.max(0.7 * dpr, R * 0.017);
		const web = 0.36 * LOOK.web * (0.75 + 0.5 * this.energy * LOOK.react + 0.3 * weight.listen) * (1 - T * (0.4 - 0.15 * Math.sin(this.time * 1.5)));

		// The colours come from styles.css and are read on every frame, so a change of the accent in Obsidian shows at once.
		const style = getComputedStyle(this.canvas);
		const { gl, flat, uniforms: u } = this;
		if (gl) {
			gl.viewport(0, 0, w, h);
			gl.disable(gl.SCISSOR_TEST);
			gl.clearColor(0, 0, 0, 0);
			gl.clear(gl.COLOR_BUFFER_BIT);
			// The canvas is as wide as the page, the form is not: leave out what stays empty.
			const side = Math.min(w, Math.ceil(S * REACH * 2.2));
			gl.enable(gl.SCISSOR_TEST);
			gl.scissor(Math.floor((w - side) / 2), 0, side, h);
			gl.uniform2f(u.mid, w / 2, h / 2);
			gl.uniform1f(u.scale, S);
			gl.uniform1f(u.th, thick / S);
			gl.uniform1f(u.web, web);
			gl.uniform1f(u.live, D);
			gl.uniform1f(u.fine, D * clamp(thick / dpr - 0.9, 0, 1));
			gl.uniform3fv(u.deep, this.rgb(style.outlineColor));
			gl.uniform3fv(u.col, this.rgb(style.color));
			gl.uniform3fv(u.light, this.rgb(style.caretColor));
			gl.uniform4fv(u.pos, pos);
			gl.uniformMatrix3fv(u.dir, false, dir);
			gl.uniform4fv(u.lo, lo);
			gl.uniform2fv(u.hi, hi);
			gl.uniform2fv(u.spark, spark);
			gl.drawArrays(gl.TRIANGLES, 0, 3);
		} else if (flat) {
			flat.clearRect(0, 0, w, h);
			flat.strokeStyle = style.color;
			flat.lineWidth = thick * 1.6;
			for (let i = 0; i < N; i++) {
				flat.beginPath();
				for (let k = 0; k <= 72; k++) {
					const at = (k / 72) * TAU;
					const r = pos[i * 4 + 3] * (1 + lo[i * 4] * Math.cos(2 * at) + lo[i * 4 + 1] * Math.sin(2 * at));
					const c = Math.cos(at) * r;
					const s = Math.sin(at) * r;
					const [X, Y, Z] = [0, 1, 2].map((j) => pos[i * 4 + j] + c * dir[i * 9 + j] + s * dir[i * 9 + 3 + j]);
					const near = (EYE / (EYE - Z)) * S;
					flat.lineTo(w / 2 + X * near, h / 2 - Y * near);
				}
				flat.stroke();
			}
		}
	}
}

/** The thinking rosette as an icon (for Obsidian's addIcon, 100 × 100): the same lines, thicker, with a knot at each crossing. */
export const ORB_ICON = "metis-orb";
export function orbIconSvg(): string {
	const at = (angle: number, radius: number) => `${(50 + Math.cos(angle) * radius).toFixed(1)} ${(50 + Math.sin(angle) * radius).toFixed(1)}`;
	const lines = Array.from({ length: N }, (_, i) => {
		const points = Array.from({ length: 60 }, (_, k) => at((k / 60) * TAU, 36 * (1 + 0.3 * Math.cos(2 * ((k / 60) * TAU - (i * Math.PI) / N)))));
		return `<path d="M${points.join("L")}Z"/>`;
	});
	// Neighbouring lines meet halfway between two tips, once outside and once inside.
	const knots = Array.from({ length: 12 }, (_, k) => {
		const [cx, cy] = at((k * TAU) / 12, k % 2 ? 36 * 1.15 : 36 * 0.85).split(" ");
		return `<circle cx="${cx}" cy="${cy}" r="4.5"/>`;
	});
	return `<g fill="none" stroke="currentColor" stroke-width="5" stroke-linejoin="round">${lines.join("")}</g><g fill="currentColor" stroke="none">${knots.join("")}</g>`;
}

/** How far apart the lines of the button may stand, so that they stay inside it. */
const SMALL = 41;

/**
 * The form as a drawing for the button: the rosette of the icon, which opens into the three loose lines and
 * closes again. A drawing costs nothing while it stands still, unlike the form in space.
 */
export class FormIcon {
	private lines: SVGPathElement[];
	private knots: SVGGElement;
	private at = 0;
	private goal = 0;
	private speed = 0;
	private frame = 0;
	private last = 0;

	constructor(el: HTMLElement) {
		const drawing = new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" class="svg-icon">${orbIconSvg()}</svg>`, "image/svg+xml");
		el.replaceChildren(el.ownerDocument.importNode(drawing.documentElement, true));
		this.lines = [...el.querySelectorAll("path")];
		this.knots = el.querySelectorAll("g")[1];
	}

	/** 0 is the rosette, 1 the loose lines. Turned round on the way, it slows down first, like a spring. */
	to(goal: 0 | 1) {
		this.goal = goal;
		if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
			this.at = goal;
			this.speed = 0;
			this.show();
		} else if (!this.frame) {
			this.last = performance.now();
			this.frame = window.requestAnimationFrame(this.tick);
		}
	}

	close() {
		window.cancelAnimationFrame(this.frame);
		this.frame = 0;
	}

	private tick = (now: number) => {
		// Small steps keep the spring calm when a frame comes late.
		let left = clamp((now - this.last) / 1000, 0, 0.05);
		this.last = now;
		for (; left > 0; left -= 0.004) {
			const dt = Math.min(left, 0.004);
			this.speed += (170 * (this.goal - this.at) - 22 * this.speed) * dt;
			this.at += this.speed * dt;
		}
		const there = Math.abs(this.goal - this.at) < 0.002 && Math.abs(this.speed) < 0.01;
		if (there) this.at = this.goal;
		this.show();
		this.frame = there ? 0 : window.requestAnimationFrame(this.tick);
	};

	private show() {
		const k = this.at;
		const mix = (a: number, b: number) => a + (b - a) * k;
		this.lines.forEach((line, i) => {
			const [x, y, r] = FLAT[i];
			// Both rest on the same numbers as the form in space, so the two look alike.
			const [cx, cy] = [mix(0, x * SMALL), mix(0, y * SMALL)];
			const radius = mix(36, r * SMALL);
			const axis = mix((i * TAU) / N, LINES[i][4]);
			const bend = mix(0.3, 0.06);
			const points = Array.from({ length: 60 }, (_, j) => {
				const a = (j / 60) * TAU;
				const q = radius * (1 + bend * Math.cos(2 * (a - axis)));
				return `${(50 + cx + Math.cos(a) * q).toFixed(2)} ${(50 - cy - Math.sin(a) * q).toFixed(2)}`;
			});
			line.setAttribute("d", `M${points.join("L")}Z`);
		});
		this.knots.setCssStyles({ opacity: String(clamp(1 - k * 3, 0, 1)) });
	}
}

/** Where the answer will stand, the form thinks, with a word beside it. Returns the word; the form fades in by itself. */
export function thinkingRow(thread: HTMLElement, orb: VoiceOrb | null, text: string): HTMLElement {
	const row = thread.createDiv("mt-talk-wait");
	if (orb) {
		orb.set("think");
		orb.el.removeClass("mt-in", "is-small");
		orb.el.setCssStyles({ animationDelay: "" });
		row.append(orb.el);
	}
	return row.createSpan({ text });
}
