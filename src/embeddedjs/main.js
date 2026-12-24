// ============================================================
//  Yoshi Flower Watch Face — Pebble Round 2 (Gabbro)
// ============================================================
//
//  MEMORY RULES (measured; see MEMORY.md before restructuring this file)
//  The JS object ("slot") pool is sized in src/c/mdbl.c to fit in SYSTEM
//  memory. If this file outgrows it, the face dies at launch. What costs slots:
//    - every module-level const/let/function, AGAIN for each function using it
//    - every function (~7), so prefer a few methods over many helpers
//  So all state lives on the one `face` object, and tuning numbers are written
//  where they are used, with a comment, instead of as named constants.

import Poco from "commodetto/Poco";
import parseBMF from "commodetto/parseBMF";
import parseRLE from "commodetto/parseRLE";
import Timer from "timer";
import Accelerometer from "embedded:sensor/Accelerometer";
import Battery from "embedded:sensor/Battery";
import Message from "pebble/message";

// Pebble draws straight into the frame buffer, so Poco's display list and
// pixel buffers are never used: ask for the smallest it accepts.
const render = new Poco(screen, { displayListLength: 64, pixels: screen.width });

const font = parseBMF(new Resource("MarkerFelt10-20.fnt"));
font.bitmap = parseRLE(new Resource("MarkerFelt10-20-alpha.bm4"));

// The petals from back to front, by position (1 = 12 o'clock, clockwise): 2, 4, 8
// and 10 o'clock, then 1, 5, 7 and 11, then 12, 3, 6 and 9 on top.
const layers = [3, 5, 9, 11, 2, 6, 8, 12, 1, 4, 7, 10];

const face = {
	// ── Settings (phone config page; saved as localStorage "settings") ──
	// Colors are 24-bit RGB ints. yoshiColor: 0 green, 1 light blue, 2 red, 3 yellow.
	set: {
		bg: 0x55FFAA, dot: 0x00AA55,
		showDots: true, showDate: true, showWeather: true, useFahrenheit: true,
		yoshiMode: false, yoshiColor: 0
	},

	// ── State ───────────────────────────────────────────────────
	date: new Date,
	hour: 0,          // the real hour, 0..23
	shown: 0,         // the hour the FLOWER displays: catches up when you look
	weather: null,    // { c: tenths of a degree C, code: WMO weather code, +100 at night }
	weatherAt: 0,     // when it arrived
	wantWeather: true,

	// Art slot -> resource id (see slotOf). null until known.
	res: null,
	scanned: false,

	// Art kept in memory. Everything here is loaded on first use.
	petals: [],       // the 3 idle petal images
	spun: [],         // one rotating copy of each...
	spunAt: [],       // ...and the angle it is currently at
	spunBase: -1,
	faces: [], faceSet: -1,
	bee: null, beeAt: -1, beeX: 0, beeY: 0,
	head: null, headKey: -1,
	tongue: null, ball: null, tongueAt: -1, tongueX: 0, tongueY: 0, ballY: 0,
	icon: null, iconKey: -1,

	// Animation window after a flick/tap: 32 ticks of 250ms = ~8s.
	tick: 0, animLeft: 0, animTimer: null,

	// Petal catch-up cascade.
	plan: [], planStart: 0, planTimer: null,

	// Charging.
	charging: false, percent: 0, chargeTick: 0, chargeTimer: null, filling: false,
	covered: false,   // something is in front of the face: a notification, the charging screen
	still: null,      // the growing (0-2) and falling (3-5) petal images
	moving: [],       // each one turned to where it is now: { pos, px, image }

	// Sensor/message instances: must stay referenced or the GC unsubscribes them.
	accel: null, battery: null, channel: null,

	// ── Resources ───────────────────────────────────────────────
	// The build shuffles resource ids, so art is identified by its viewbox size,
	// stamped by tools/tag_pdcs.py. KEEP IN SYNC WITH THAT SCRIPT, which also packs
	// each image as a one-frame SEQUENCE: PebbleOS 4.17+ never frees a
	// PebbleDrawCommandImage once opened, but it does free these. Slots:
	//   0-2 petal   3-5 petal_fall   6-8 petal_grow   9-20 faces (6 sets x 2)
	//   21 bee   22-27 weather (cloudy, pcloudy, clear, rain, snow, storm)
	//   28-59 Yoshi heads (4 colors x 8 directions)   60 tongue shaft   61 its ball
	//   62-66 more weather (clear night, pcloudy night, drizzle, foggy, sleet)
	//   67 petal_fold
	slotOf(image) {
		const w = image.width, h = image.height;
		if (h === 130) return w >= 60 ? w - 60 : w === 53 ? 67 : w - 44;
		if (h === 106 || h === 107) return 9 + (w - 104) * 2 + h - 106;
		if (w >= 145) return 28 + (w - 145) * 8 + h - 145;
		if (h === 152) return 60;
		if (h === 25) return 61;
		if (h === 50) return 21;
		if (h === 30) return 22;
		if (h === 41) return w === 40 ? 25 : 64;
		return [24, 26, 27, 62, 66, 23, 63, 65][w - 40];
	},
	art(slot) {
		const id = this.res?.[slot];     // no list yet during the first launch's scan
		if (!id) return null;
		let image;
		try { image = new Poco.PebbleDrawCommandSequence(id); } catch { return null; }
		if (this.slotOf(image) === slot) return image;
		this.scan();              // saved ids are from an older build: look again
		return null;
	},
	// Art scaled for this screen. The Round 2 (260px) uses it as drawn.
	fit(image) {
		const s = render.width / 260;
		try { return (!image || s === 1) ? image : image.clone().scale(s, s); }
		catch { return null; }
	},
	// A scaled copy turned about (px, py); null if there is no memory for it.
	turned(image, angle, px, py, sx, sy) {
		try { return image.clone().scale(sx, sy).rotate(angle, px, py); }
		catch { return null; }
	},
	save(key, value) {
		try { localStorage.setItem(key, JSON.stringify(value)); } catch { }
	},
	// Free dropped images now. Many small asks overflow the chunk pool, which makes
	// the GC run. (One ask larger than the pool would abort the app.)
	clean() {
		for (let i = 0; i < 24; i++) new ArrayBuffer(1024);
	},
	// First launch of a new build: open every resource once to learn the ids,
	// 3 per timer job.
	scan() {
		if (this.scanned) return;
		this.scanned = true;
		const found = new Uint8Array(68);
		let id = 1;
		const step = () => {
			this.clean();
			for (let n = 0; n < 3 && id <= 69; n++, id++) {     // 68 images + the menu icon
				try { found[this.slotOf(new Poco.PebbleDrawCommandSequence(id))] = id; } catch { }
			}
			if (id <= 69) {
				Timer.set(step);
				return;
			}
			this.res = found;
			this.save("resmap2", Array.from(found));
			if (this.charging) {                    // it started with no art: start over
				this.charging = false;
				this.setCharging(true);
				return;
			}
			this.loadFace();
			this.draw();
		};
		Timer.set(step);
	},

	// ── Bloom cycle ─────────────────────────────────────────────
	// Position 1 is the top petal; position k (2..12) is the (k-1) o'clock petal.
	//   Midnight: bare.  AM: the petal for each hour blooms.
	//   Noon: all 12.    PM: one falls each hour, starting from the top.
	petalCount() {
		const h = this.shown;
		return h <= 12 ? h : 24 - h;
	},
	// Face sets cover two petal counts each: 12-11 is set 0 ... 2-1 is set 5.
	// Yoshi hides the smiley, except while charging.
	loadFace() {
		if (!this.res) return;
		let set = -1;
		if (this.charging) set = 0;
		else if (!this.set.yoshiMode) set = Math.min((12 - this.petalCount()) >> 1, 5);
		if (set === this.faceSet && (set < 0 || this.faces.length)) return;
		this.faceSet = set;
		this.faces = [];
		if (set < 0) return;
		for (let i = 0; i < 2; i++) {
			const image = this.fit(this.art(9 + set * 2 + i));
			if (image) this.faces.push(image);
		}
	},

	// ── Animation ───────────────────────────────────────────────
	// Idle is a still frame repainted each minute, with the hour's petal
	// folded (see hourPetal). A flick, or coming back from a menu, plays ~8s of
	// animation and any petal changes missed since last time.
	look() {
		if (this.charging) return;
		this.animLeft = 32 + (this.animLeft & 7);   // finish the hour petal's loop first
		this.animTimer ??= Timer.repeat(() => {
			this.tick++;
			if (--this.animLeft <= 0) {
				Timer.clear(this.animTimer);
				this.animTimer = null;
				this.animLeft = 0;
			}
			if (!this.planTimer) this.draw();       // a running cascade draws for us
			// Images live outside the pool the GC watches, so keep it running.
			new ArrayBuffer(2048);
		}, 250);
		this.catchUp();
	},
	// Play every missed hour, oldest first, each starting 0.5s after the last.
	// PM hours drop a petal; AM hours and noon grow one.
	catchUp() {
		if (this.planTimer) return;
		let gap = (this.hour - this.shown + 24) % 24;
		if (!gap) return;
		if (gap > 6) {                              // too many to watch: skip ahead
			gap = 6;
			this.shown = (this.hour + 18) % 24;
			this.loadFace();
		}
		this.moving = [];                           // the hour petal moves on
		for (let i = 1; i <= gap; i++) {
			const h = (this.shown + i) % 24, grow = h > 0 && h <= 12;
			this.plan.push({
				h, grow,
				pos: h === 0 ? 12 : h === 12 ? 1 : h < 12 ? h + 1 : h - 12,
				frame: -1, image: null
			});
		}
		this.planStart = Date.now();
		this.planTimer = Timer.repeat(() => this.cascade(), 200);
		this.cascade();
	},
	cascade() {
		const elapsed = Date.now() - this.planStart, s = render.width / 260;
		let playing = false;
		for (let i = 0; i < this.plan.length; i++) {
			const step = this.plan[i], t = elapsed - i * 500;
			if (step.frame === 3) continue;         // finished
			playing = true;
			if (t < 0) continue;                    // not its turn yet
			if (step.frame < 0) {                   // starting: the flower changes now
				this.shown = step.h;
				// The face restarts whenever another app is opened: remember the flower.
				this.save("flowerState", { shown: this.shown });
				this.loadFace();
			}
			const frame = Math.min((t / 400) | 0, 3);
			if (frame === step.frame) continue;
			step.frame = frame;
			step.image = null;
			if (frame === 3) continue;
			step.image = this.turned(this.art((step.grow ? 6 : 3) + frame), (1 - step.pos) * (Math.PI / 6),
				((step.grow ? 50 : 63) + frame) * s >> 1, 130 * s | 0, s, s);
		}
		playing = playing && this.plan.some(step => step.frame !== 3);
		if (!playing) {
			this.endCascade();
			// Then show the new hour's petal for a full 8s, starting whole.
			if (this.animLeft) this.animLeft = 35;
		}
		this.draw();
		new ArrayBuffer(2048);                      // keep the GC running
	},
	endCascade() {
		Timer.clear(this.planTimer);
		this.planTimer = null;
		this.plan = [];
	},

	// 11 AM and 1 PM have the same 11 petals, so the current hour's own petal says
	// which it is. Standing still, it's folded. While animating it loops every 8
	// ticks (2s): in the AM it grows in, in the PM (from noon) it falls away, then
	// it stays whole for a second. Returns what to draw at its position (no image:
	// nothing), or null for the usual petal.
	hourPetal() {
		const h = this.shown, am = h < 12, t = -this.animLeft & 7;
		// Midnight has no petal. A running cascade moves petals itself.
		if (!h || !this.res || this.planTimer) return null;
		const pos = am ? h + 1 : h - 11;
		let i = 6;
		if (this.animLeft) {
			if (!t || t > 4) return null;
			i = am ? t - 2 : t + 2;
			if (i < 0 || i > 5) return { pos };
		}
		const move = this.moved(i, pos);
		return move.image ? move : null;
	},

	// ── Charging ────────────────────────────────────────────────
	// The flower becomes a progress bar: petals fill clockwise to the charge level.
	setCharging(on) {
		if (on === this.charging) return;
		this.charging = on;
		this.spun = [];
		this.spunAt = [];
		this.spunBase = -1;
		this.moving = [];
		if (on) {
			if (this.animTimer) Timer.clear(this.animTimer);
			this.animTimer = null;
			this.animLeft = 0;
			if (this.planTimer) this.endCascade();
			// Let go of art that charging doesn't show, then open everything the
			// animation needs before it starts, so that nothing is read from flash
			// in the middle of a frame.
			this.loadPetals();
			this.petals = this.petals.slice(0, 1);
			this.bee = this.head = this.tongue = this.ball = this.icon = null;
			this.beeAt = this.headKey = this.tongueAt = this.iconKey = -1;
			this.clean();
			this.still = [];
			this.loadFace();
			this.startLap();
			return;
		}
		if (this.chargeTimer) Timer.clear(this.chargeTimer);
		this.chargeTimer = this.still = null;
		this.petals = [];
		this.clean();
		this.loadFace();
		this.draw();
		if (!this.covered) this.look();
	},
	// The charging animation from the top. Behind something else, it waits on the
	// first frame until focus() says we're visible.
	startLap() {
		if (this.chargeTimer) Timer.clear(this.chargeTimer);
		this.chargeTimer = null;
		this.chargeTick = 0;
		this.moving = [];
		for (let i = this.still.length; i < 6; i++) this.still.push(this.art(i < 3 ? 6 + i : i));
		this.draw();
		if (!this.covered) this.chargeNext();
	},
	// Something finished covering the face (false) or uncovering it (true). PebbleOS
	// shows its own charging screen when plugged in, and no setting or app can stop
	// it, so the lap waits until it's gone.
	focus(visible) {
		this.covered = !visible;
		if (this.charging) {
			this.moving = [];
			this.clean();                           // make room for the falling petals
			this.startLap();
		}
		else if (visible) this.look();
	},
	// The lap and the filling go by the clock, a step every 85ms: a watch too slow to
	// draw every step skips some but keeps the pace. After that it's a calm ~6 frames
	// a second. Always rest before the next frame: the system copies the screen when
	// IT is ready, even halfway through our drawing, so frames drawn back to back
	// show up with pieces missing.
	chargeNext(took = 0) {
		const last = Date.now() - took, pace = this.filling ? 85 : 167;
		this.chargeTimer = Timer.set(() => {
			const from = Date.now();
			this.chargeTick += this.filling ? Math.min((from - last) / 85, 3) : 1;
			this.draw();
			new ArrayBuffer(4096);                  // keep the GC running
			this.chargeNext(Date.now() - from);
		}, Math.max(pace - took, 70));
	},

	// ── Phone settings ──────────────────────────────────────────
	applySettings(map) {
		const set = this.set;
		const get = (key, was) => map.has(key) ? Number(map.get(key)) : was;
		set.bg  = get("BackgroundColor", set.bg)  & 0xFFFFFF;
		set.dot = get("DotColor",        set.dot) & 0xFFFFFF;
		set.showDots      = !!get("ShowDots",        set.showDots);
		set.showDate      = !!get("ShowDate",        set.showDate);
		set.showWeather   = !!get("ShowWeather",     set.showWeather);
		set.useFahrenheit = !!get("TemperatureUnit", set.useFahrenheit);
		set.yoshiMode     = !!get("YoshiMode",       set.yoshiMode);
		set.yoshiColor    = Math.max(0, Math.min(3, get("YoshiColor", set.yoshiColor) | 0));
		this.save("settings", set);
		// Keep only the art this mode uses.
		if (set.yoshiMode) { this.bee = null; this.beeAt = -1; }
		else { this.head = this.tongue = this.ball = null; this.headKey = this.tongueAt = -1; }
		this.loadFace();
		this.draw();
	},

	// ── Weather ─────────────────────────────────────────────────
	// The phone does the work (src/pkjs/weather.js): it finds the location, gets
	// the weather and sends one message back. Don't use Location or fetch() here:
	// they send messages of their own, and two at once crash the face.
	askWeather() {
		this.wantWeather = true;
		try {
			this.channel.write(new Map([["WeatherRequest", 1]]));
			this.wantWeather = false;
		} catch { }                                 // phone not ready: onWritable asks then
	},
	setWeather(map) {
		this.weather = { c: Number(map.get("WeatherTemp")), code: Number(map.get("WeatherCode")) };
		this.weatherAt = Date.now();
		this.save("weather", this.weather);
		this.save("weatherTime", this.weatherAt);
		if (!this.animTimer && !this.planTimer && !this.charging) this.draw();
	},

	// ── Drawing ─────────────────────────────────────────────────
	draw(event) {
		if (event?.date) this.date = event.date;
		try {
			if (this.charging) this.drawCharging();
			else {
				const move = this.hourPetal();      // may load art, so before painting
				this.drawBackground();
				this.drawPetals(move);
				render.begin();
				this.drawCenter();
				this.drawInfo();
				render.end();
			}
		} catch {
			// Never let a drawing error take the watch down; skip this frame.
			try { render.end(); } catch { }
		}
	},
	drawBackground() {
		const W = render.width, H = render.height, round = W === H;
		const color = v => render.makeColor(v >> 16 & 0xFF, v >> 8 & 0xFF, v & 0xFF);
		const dot = color(this.set.dot);
		render.begin();
		render.fillRectangle(color(this.set.bg), 0, 0, W, H);
		if (this.set.showDots) {
			// A 28px grid centered on the flower, odd rows offset by half, so it mirrors
			// left to right and top to bottom. On the round screen, only dots that
			// show at least partly (134px: the 130px radius plus half a dot).
			for (let row = -4; row <= 4; row++) {
				const dy = row * 28, y = (H >> 1) + dy;
				for (let dx = (row & 1 ? 14 : 0) - 140; dx <= 140; dx += 28) {
					const x = (W >> 1) + dx;
					if (round ? dx * dx + dy * dy >= 134 * 134 : x < -4 || x > W + 4) continue;
					render.fillRectangle(dot, x - 2, y - 4, 4, 1);
					render.fillRectangle(dot, x - 3, y - 3, 6, 1);
					render.fillRectangle(dot, x - 4, y - 2, 8, 4);
					render.fillRectangle(dot, x - 3, y + 2, 6, 1);
					render.fillRectangle(dot, x - 2, y + 3, 4, 1);
				}
			}
		}
		render.end();
	},
	// The 3 idle petal images, loaded once.
	loadPetals() {
		if (this.petals.length || !this.res) return;
		for (let i = 0; i < 3; i++) {
			const image = this.art(i);
			if (!image) { this.petals = []; return; }
			this.petals.push(image);
		}
	},
	drawPetals(move) {
		this.loadPetals();
		if (!this.petals.length) return;
		const s = render.width / 260, CX = render.width >> 1, CY = render.height >> 1;
		const h = this.shown, py = 130 * s | 0;
		// Each petal's frame is offset by its position, and advances about once a
		// second while animating, so the wiggle travels around the flower.
		const base = this.animLeft ? (this.tick + 2 >> 2) % 3 : 0;
		// Petals sharing a frame share one copy, turned from place to place. Each
		// turn is then a multiple of 90 degrees, which is exact. Other angles lose
		// a little to rounding every time (petals visibly shrank within a day), so
		// start from fresh copies whenever the frames move.
		if (base !== this.spunBase) {
			this.spunBase = base;
			this.spun = [];
		}
		for (let n = 0; n < 12; n++) {
			const pos = layers[n];
			let on = h === 12 || (h < 12 ? pos >= 2 && pos <= h + 1 : pos >= h - 11);
			// Petals growing or falling in a cascade, in their own layer.
			for (let i = 0; i < this.plan.length; i++) {
				const step = this.plan[i];
				if (step.pos !== pos) continue;
				if (step.image) {
					render.begin();
					render.drawDCI(step.image, CX - (((step.grow ? 50 : 63) + step.frame) * s >> 1), CY - py);
					render.end();
				}
				if (step.grow && step.frame >= 0 && step.frame < 3) on = false;   // not whole yet
			}
			if (!on) continue;
			if (pos === move?.pos) {
				if (move.image) {
					render.begin();
					render.drawDCI(move.image, CX - move.px, CY - py);
					render.end();
				}
				continue;
			}
			const i = (base + pos) % 3, angle = (1 - pos) * (Math.PI / 6), px = (60 + i) * s >> 1;
			if (!this.spun[i]) {
				this.spun[i] = this.petals[i].clone().scale(s, s);
				this.spunAt[i] = 0;
			}
			this.spun[i].rotate(angle - this.spunAt[i], px, py);
			this.spunAt[i] = angle;
			render.begin();
			render.drawDCI(this.spun[i], CX - px, CY - py);
			render.end();
		}
	},
	drawCenter() {
		if (!this.res) return;
		const s = render.width / 260, CX = render.width >> 1, CY = render.height >> 1;
		const minute = this.date.getMinutes(), angle = minute * Math.PI / 30;
		if (this.set.yoshiMode) {
			// Head: the nearest of 8 directions to the minute.
			const key = this.set.yoshiColor * 8 + Math.round(minute / 7.5) % 8;
			if (key !== this.headKey) {
				this.head = null;                   // let the old one go first
				this.head = this.fit(this.art(28 + key));
				this.headKey = this.head ? key : -1;
			}
			// Tongue: a shaft that stretches from the mouth (52px below center), and a
			// ball on its end that keeps its shape. The ball sits on the minute mark,
			// touching the edge of the screen: that is 130px from the CENTER, and aiming
			// at 132 makes up for rounding, so no background shows past the tip.
			if (minute !== this.tongueAt) {
				const shaft = this.art(60), ball = this.art(61);
				if (shaft && ball) {
					const mouth = Math.round(52 * s), reach = Math.round(132 * s), px = Math.round(12 * s);
					const vx = reach * Math.sin(angle), vy = -reach * Math.cos(angle) - mouth;
					const turn = -Math.atan2(vx, -vy);
					// Both turn about the mouth, so they stay in line. The shaft stops 14px
					// short of the tip, hidden under the ball.
					const tip = Math.round(Math.sqrt(vx * vx + vy * vy)), end = tip - Math.round(14 * s);
					this.tongue = this.turned(shaft, turn, px, end, s, end / 152);
					this.ball = this.turned(ball, turn, px, tip, s, s);
					this.tongueX = CX - px;
					this.tongueY = CY + mouth - end;
					this.ballY = CY + mouth - tip;
					this.tongueAt = minute;
				}
			}
			if (this.head) render.drawDCI(this.head, CX - (145 * s >> 1), CY - (145 * s >> 1));
			if (this.tongue) render.drawDCI(this.tongue, this.tongueX, this.tongueY);
			// The ball is drawn last, in drawInfo, so it's on top of the date and weather.
			return;
		}
		// Smiley, flipping between its 2 frames about once a second while animating.
		const i = (this.animLeft && this.faces.length > 1) ? (this.tick >> 2) & 1 : 0;
		if (this.faces[i])
			render.drawDCI(this.faces[i], CX - ((104 + this.faceSet) * s >> 1), CY - ((106 + i) * s >> 1));
		// The bee is the minute hand.
		if (minute !== this.beeAt) {
			const image = this.art(21);
			if (image) {
				const p = 50 * s >> 1, r = Math.round(116 * s);
				this.bee = this.turned(image, Math.PI - angle, p, p, s, s);
				this.beeX = Math.round(CX + r * Math.sin(angle)) - p;
				this.beeY = Math.round(CY - r * Math.cos(angle)) - p;
				this.beeAt = minute;
			}
		}
		// It's drawn last, in drawInfo, so it's on top of the date and weather.
	},
	// Date and weather: on the side petals (round), or in the corners (Time 2).
	drawInfo() {
		const W = render.width, H = render.height, s = W / 260, round = W === H, set = this.set;
		const CX = W >> 1, CY = H >> 1, half = font.height >> 1, date = this.date;
		// Side petals' middles. In Yoshi mode the text moves out 10px to clear his head.
		const out = round && set.yoshiMode ? 10 : 0, r = Math.round(W * 0.31);
		const dx = Math.round(r * Math.sin(Math.PI / 3)), upY = Math.round(CY - r / 2);
		if (set.showDate) {
			const day = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"][date.getDay()];
			const month = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"][date.getMonth()]
				+ " " + String(date.getDate()).padStart(2, "0");
			const dayW = render.getTextWidth(day, font), monthW = render.getTextWidth(month, font);
			if (round) {
				this.text(day, CX - dx - (dayW >> 1) - out, upY - half);
				this.text(month, CX - r - (monthW >> 1) - 5 - out, CY - half);
			}
			else {
				this.text(day, 10, H - 10 - font.height);
				this.text(month, W - 10 - monthW, H - 10 - font.height);
			}
		}
		if (set.showWeather) {
			const c = this.weather?.c;
			const temp = this.weather ? String(Math.round(set.useFahrenheit ? c * 0.18 + 32 : c / 10)) : "--";
			const w = render.getTextWidth(temp, font);
			const x = round ? CX + dx - (w + 11 >> 1) + 5 + out : 10, y = round ? upY - half : 10;
			this.text(temp, x, y);
			// Degree ring, drawn by hand: the font has no such glyph.
			const white = render.makeColor(255, 255, 255), dx9 = x + w + 2;
			render.fillRectangle(white, dx9, y + 1, 9, 9);
			render.fillRectangle(render.makeColor(0, 0, 0), dx9 + 1, y + 2, 7, 7);
			render.fillRectangle(white, dx9 + 3, y + 4, 3, 3);
			for (let i = 0; i < 4; i++)
				render.fillRectangle(white, dx9 + (i & 1 ? 7 : 1), y + (i & 2 ? 8 : 2), 1, 1);
			if (this.weather && this.res) {
				// WMO codes: 0 clear, 1-2 some cloud, 3 overcast, 45-48 fog, 51-55 drizzle,
				// 56-57 and 66-67 freezing rain (sleet), 61-65 rain, 71-77 snow, 80-82 rain
				// showers, 85-86 snow showers, 95+ storms. The phone adds 100 at night.
				const night = this.weather.code >= 100, code = this.weather.code % 100;
				const slot = code === 0 ? (night ? 62 : 24) : code <= 2 ? (night ? 63 : 23)
					: code === 3 ? 22 : code <= 48 ? 65 : code <= 55 ? 64 : code <= 57 ? 66
					: code <= 65 ? 25 : code <= 67 ? 66 : code <= 77 ? 26 : code <= 82 ? 25
					: code <= 86 ? 26 : 27;
				if (slot !== this.iconKey) {
					this.icon = this.fit(this.art(slot));
					this.iconKey = this.icon ? slot : -1;
				}
				// The size it was drawn at (its viewbox is a tag, see slotOf).
				const iw = (slot === 23 || slot === 63 || slot === 65 ? 45 : 40) * s;
				const ih = (slot === 22 ? 30 : 40) * s;
				if (this.icon) {
					if (round) render.drawDCI(this.icon, CX + r - (iw >> 1) + out, CY - (ih >> 1));
					else render.drawDCI(this.icon, W - 10 - (iw | 0), 10);
				}
			}
		}
		// The minute hand goes on top of the date and weather: the bee, or the ball
		// of Yoshi's tongue.
		if (!set.yoshiMode) {
			if (this.bee) render.drawDCI(this.bee, this.beeX, this.beeY);
		}
		else if (this.ball) render.drawDCI(this.ball, this.tongueX, this.ballY);
	},
	// Black text with a 2px white outline.
	text(string, x, y) {
		const white = render.makeColor(255, 255, 255);
		for (let dy = -2; dy <= 2; dy += 2)
			for (let dx = -2; dx <= 2; dx += 2)
				if (dx || dy) render.drawText(string, font, white, x + dx, y + dy);
		render.drawText(string, font, render.makeColor(0, 0, 0), x, y);
	},
	// Prepares every image first and paints second, to keep the painting short.
	drawCharging() {
		this.loadPetals();
		const s = render.width / 260, CX = render.width >> 1, CY = render.height >> 1;
		const py = 130 * s | 0, t = this.chargeTick | 0, full = [], moves = [];
		this.filling = t < 36;
		if (t < 36) {
			// Flourish: one lap, 3 ticks per petal. The front petal grows, two
			// follow it, and the fourth back falls.
			const lead = (t / 3) | 0, frame = t % 3;
			this.moving = [];                       // each is only used once here
			full.push((lead + 11) % 12 + 1, (lead + 10) % 12 + 1);
			moves.push(this.moved(frame, lead + 1), this.moved(3 + frame, (lead + 9) % 12 + 1));
		}
		else {
			if (this.still) this.still.length = 3;  // nothing falls from here on
			// Fill to the level (0% = top petal, 50% = 6 o'clock, 100% = all 12),
			// then pulse the last petal.
			const level = Math.max(1, Math.min(12, Math.round(this.percent * 0.11) + 1));
			const step = 1 + ((t - 36) / 3 | 0), last = this.percent >= 100 ? 13 : Math.min(step, level);
			this.filling = step < level && last < 13;
			for (let pos = 1; pos < last; pos++) full.push(pos);
			if (last < 13) moves.push(this.moved(step < level ? (t - 36) % 3 : [0, 1, 2, 1][t & 3], last));
		}
		// Full petals: 3 copies, each only ever turned by quarter turns (exact).
		if (this.petals.length) for (let k = 0; k < 3; k++) {
			this.spun[k] ??= this.turned(this.petals[0], -k * (Math.PI / 6), 60 * s >> 1, py, s, s);
			this.spunAt[k] ??= 0;
		}
		// The smiley keeps the same calm pace throughout.
		const flip = t >> (this.filling ? 3 : 2) & 1, face = this.faces[this.faces.length > 1 ? flip : 0];

		this.drawBackground();
		render.begin();
		for (let n = 0; n < 12; n++) {
			const pos = layers[n], k = (pos - 1) % 3, quarter = (pos - 1) / 3 | 0, image = this.spun[k];
			if (image && full.includes(pos)) {
				image.rotate((this.spunAt[k] - quarter) * (Math.PI / 2), 60 * s >> 1, py);
				this.spunAt[k] = quarter;
				render.drawDCI(image, CX - (60 * s >> 1), CY - py);
			}
			for (let i = 0; i < moves.length; i++)
				if (moves[i].pos === pos && moves[i].image)
					render.drawDCI(moves[i].image, CX - moves[i].px, CY - py);
		}
		if (face) render.drawDCI(face, CX - (104 * s >> 1), CY - ((106 + flip) * s >> 1));
		render.end();
	},
	// Growing (0-2), falling (3-5) or folded (6) petal image i, turned to a position.
	// Charging has the ones it uses open already.
	moved(i, pos) {
		let move = this.moving[i];
		if (move?.pos !== pos || !move.image) {
			const s = render.width / 260, px = (i < 3 ? 50 + i : i < 6 ? 60 + i : 50) * s >> 1;
			move = this.moving[i] = {
				pos, px,
				image: this.turned(this.still ? this.still[i] : this.art(i < 3 ? 6 + i : i < 6 ? i : 67), (1 - pos) * (Math.PI / 6), px, 130 * s | 0, s, s)
			};
		}
		return move;
	},

	// ── Startup ─────────────────────────────────────────────────
	start() {
		const saved = key => {
			try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
		};
		const settings = saved("settings");
		for (const key in settings)
			if (typeof settings[key] === typeof this.set[key]) this.set[key] = settings[key];

		this.hour = this.date.getHours();
		const shown = saved("flowerState")?.shown;
		this.shown = typeof shown === "number" ? shown % 24 : this.hour;
		// Show the last weather (up to 3 hours old) until the update arrives.
		const at = Number(saved("weatherTime")), weather = saved("weather");
		if (Date.now() - at < 10800000 && typeof weather?.c === "number") {
			this.weather = weather;
			this.weatherAt = at;
		}

		// Saved ids are trusted only if three known images are where they should be.
		const ids = saved("resmap2");
		if (ids?.length === 68) {
			this.res = Uint8Array.from(ids);
			if (!(this.art(0) && this.art(9) && this.art(21))) this.res = null;
		}
		if (!this.res) this.scan();

		// Order matters: the sensors need app heap that a large message buffer would
		// take (their default is 16KB).
		try { this.accel = new Accelerometer({ onTap: () => this.look() }); } catch { }
		try {
			const face = this;
			this.battery = new Battery({
				onSample() {
					try {
						const now = this.sample();
						face.percent = now.percent;
						face.setCharging(!!now.charging);
					} catch { }
				}
			});
		} catch { }
		try {
			const face = this;
			this.channel = new Message({
				input: 2048, output: 1024,
				// Must match the order of "messageKeys" in package.json.
				keys: ["BackgroundColor", "ShowDots", "DotColor", "ShowDate",
					"ShowWeather", "TemperatureUnit", "YoshiMode", "YoshiColor",
					"WeatherTemp", "WeatherCode", "WeatherRequest"],
				onWritable() {
					if (!face.wantWeather) return;
					face.askWeather();
					// Our own startup message may still be going out: try once more.
					if (face.wantWeather) Timer.set(() => { if (face.wantWeather) face.askWeather(); }, 3000);
				},
				onReadable() {
					try {
						const map = this.read();
						if (map.has("WeatherCode")) face.setWeather(map);
						else face.applySettings(map);
					} catch { }
				}
			});
		} catch { }

		this.loadFace();
		this.draw();

		// The battery reports only changes, so ask once for how things are now.
		let now;
		try { now = this.battery?.sample(); } catch { }
		if (now) this.percent = now.percent;
		if (now?.charging) this.setCharging(true);
		else this.look();

		watch.addEventListener("minutechange", event => {
			const hour = event.date.getHours();
			if (hour !== this.hour) {
				this.hour = hour;
				if (this.animLeft) this.catchUp();      // they're looking right now
			}
			if (this.charging) this.date = event.date;   // its own timer draws
			else this.draw(event);
			// Weather: every hour, or every 5 minutes while an answer is overdue.
			const minute = event.date.getMinutes();
			if (!minute || (minute % 5 === 0 && Date.now() - this.weatherAt > 3900000)) this.askWeather();
		});
		watch.addEventListener("didFocus", visible => this.focus(visible));
	}
};

face.start();
