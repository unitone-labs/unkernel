// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// NetStack backend wrapper that answers plain-HTTP connections to chosen
// host names with the host's fetch() instead of the inner backend: a
// minimal HTTP/1.1 server per connection (GET and HEAD, keep-alive with
// pipelining, answered strictly in order). Everything else goes to the
// inner backend. A function route also takes requests with a body (POST,
// PUT, PATCH, DELETE, OPTIONS; Content-Length or chunked, up to
// MAX_BODY): the body is read whole, then handed to the route.
//
//   fetchRoutes(inner, { "example.org": "https://cors.example/base" })
//
// A routed name resolves to a reserved address of 198.51.100.0/24
// (TEST-NET-2: outside Wisp's 198.18.0.0/15 and the guest's 10.0.2.0/24,
// and passed through by NetStack.backendHost()). A connection to it on port
// 80 is served here; on another port it goes to the inner backend by name
// (https to the real host), or is refused without one. UDP to it is refused.
// UDP to anything else goes to the inner backend's udp(), if it has one.
//
// A string route rewrites the URL's prefix (http://HOST/path?q becomes
// BASE/path?q) and forwards only the headers in FORWARD_HEADERS; a
// function route gets a Request with the guest's headers.

import type { NetBackend, NetConnection, NetConnectionEvents, NetDatagramEvents, NetDatagramSocket } from "./net.ts";

/** A base URL (prefix rewrite) or a handler. */
export type FetchRoute = string | ((req: Request) => Response | Promise<Response>);

export interface FetchRoutesOptions {
	log?: (msg: string) => void;
}

/** close() aborts every served request and closes the inner backend. */
export interface FetchRoutesBackend extends NetBackend {
	close(): void;
}

/** Request headers a string route forwards (in a browser the target's CORS must allow them). */
const FORWARD_HEADERS = ["range", "if-range", "if-modified-since", "if-none-match"];
/** Response headers copied into the answer (besides the length and framing). */
const COPY_HEADERS = ["Content-Range", "ETag", "Last-Modified", "Accept-Ranges", "Content-Type"];
/** Guest headers not passed to a function route. */
const HOP_HEADERS = new Set(["host", "connection", "keep-alive", "transfer-encoding", "content-length", "upgrade", "proxy-connection", "te"]);

/** Methods a function route may receive besides GET and HEAD (with or without a body). */
const BODY_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
/** The largest request body a function route is handed; a larger one answers 413. */
export const MAX_BODY = 8 * 1024 * 1024;

const ROUTE_BASE = (198 << 24 | 51 << 16 | 100 << 8) >>> 0;
const MAX_ROUTES = 254;
const MAX_HEAD = 16 * 1024;
const REASONS: Record<number, string> = {
	200: "OK", 204: "No Content", 206: "Partial Content", 301: "Moved Permanently", 302: "Found", 304: "Not Modified",
	400: "Bad Request", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 413: "Content Too Large", 416: "Range Not Satisfiable",
	431: "Request Header Fields Too Large", 500: "Internal Server Error", 502: "Bad Gateway", 503: "Service Unavailable",
};

const enc = new TextEncoder();
/**
 * Bytes as text, one char per byte (0-255). TextDecoder("latin1") is
 * windows-1252 and turns 0x80-0x9F into other code points, which would
 * corrupt a request body.
 */
function textOf(u8: Uint8Array): string {
	let s = "";
	for (let i = 0; i < u8.length; i += 0x2000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x2000) as unknown as number[]);
	return s;
}
const ipStr = (ip: number) => `${ip >>> 24}.${(ip >>> 16) & 255}.${(ip >>> 8) & 255}.${ip & 255}`;
const normName = (s: string) => s.toLowerCase().replace(/\.$/, "");

interface Req {
	method: string;
	path: string;
	headers: [string, string][];
	/** Close the connection after this answer. */
	close: boolean;
	/** Answer this status without fetching (a bad request). */
	status?: number;
	/** The request body, read whole (function routes only). */
	body?: Uint8Array;
	/** While the body is still arriving: its length (Content-Length), or "chunked". */
	pending?: number | "chunked";
}

/** A refused connection: onClose with an error, asynchronously. */
function refused(ev: NetConnectionEvents, why: string): NetConnection {
	let dead = false;
	queueMicrotask(() => { if (!dead) ev.onClose(new Error(why)); });
	return { write() {}, end() {}, destroy() { dead = true; }, pause() {}, resume() {}, buffered: 0 };
}

/** The text the connection buffers (one char per byte), back to its bytes. */
function bytesOf(s: string): Uint8Array {
	const b = new Uint8Array(s.length);
	for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
	return b;
}

/**
 * A chunked body at the front of `text`: the decoded body and how many
 * characters it took (trailers included), null while it is incomplete, or
 * a status for a malformed or too large one.
 */
function readChunked(text: string): { body: string; used: number } | null | number {
	let at = 0, body = "";
	for (;;) {
		const eol = text.indexOf("\r\n", at);
		if (eol < 0) return text.length - at > 64 ? 400 : null;
		const size = parseInt(text.slice(at, eol).split(";")[0]!.trim(), 16);
		if (!Number.isFinite(size) || size < 0) return 400;
		at = eol + 2;
		if (size === 0) {
			// Trailers, if any, end with an empty line.
			const end = text.indexOf("\r\n", at);
			if (end < 0) return null;
			if (end === at) return { body, used: at + 2 };
			const fin = text.indexOf("\r\n\r\n", at);
			return fin < 0 ? null : { body, used: fin + 4 };
		}
		if (body.length + size > MAX_BODY) return 413;
		if (text.length < at + size + 2) return null;
		body += text.slice(at, at + size);
		at += size + 2;
	}
}

function parseHead(head: string, bodies: boolean): Req {
	const lines = head.split("\r\n");
	const [method = "", target = "", version = "", ...rest] = lines[0]!.split(" ");
	const bad = (status: number): Req => ({ method, path: "/", headers: [], close: true, status });
	if (rest.length || !/^HTTP\/1\.[01]$/.test(version)) return bad(400);
	const headers: [string, string][] = [];
	for (const l of lines.slice(1)) {
		const i = l.indexOf(":");
		if (i <= 0) return bad(400);
		headers.push([l.slice(0, i).trim().toLowerCase(), l.slice(i + 1).trim()]);
	}
	const get = (n: string) => headers.find(([k]) => k === n)?.[1];
	const conn = get("connection") ?? "";
	const close = version === "HTTP/1.0" ? !/keep-alive/i.test(conn) : /\bclose\b/i.test(conn);
	const te = get("transfer-encoding"), cl = get("content-length");
	let pending: number | "chunked" | undefined;
	if (method === "GET" || method === "HEAD") {
		if (te || Number(cl ?? 0) > 0) return bad(400);
	} else if (bodies && BODY_METHODS.has(method)) {
		if (te !== undefined) {
			if (!/^chunked$/i.test(te) || cl !== undefined) return bad(400);
			pending = "chunked";
		} else if (cl !== undefined) {
			if (!/^\d+$/.test(cl)) return bad(400);
			const n = Number(cl);
			if (n > MAX_BODY) return bad(413);
			if (n > 0) pending = n;
		}
	} else {
		return bad(405);
	}
	// Absolute form (a proxy request): keep the path.
	const path = /^https?:\/\//i.test(target) ? target.replace(/^https?:\/\/[^/]*/i, "") || "/" : target;
	if (!path.startsWith("/")) return bad(400);
	return { method, path, headers, close, ...(pending !== undefined ? { pending } : {}) };
}

/**
 * Wrap `inner` (or nothing: other names do not resolve and other
 * connections are refused) so that plain HTTP to the host names of
 * `routes` is answered with fetch().
 */
export function fetchRoutes(inner: NetBackend | undefined, routes: Record<string, FetchRoute>, opts: FetchRoutesOptions = {}): FetchRoutesBackend {
	const log = opts.log;
	const byName = new Map<string, { name: string; ip: string; route: FetchRoute }>();
	const byIp = new Map<string, { name: string; ip: string; route: FetchRoute }>();
	for (const [name, route] of Object.entries(routes)) {
		if (byName.size >= MAX_ROUTES) throw new Error(`fetchRoutes: more than ${MAX_ROUTES} routes`);
		const r = { name: normName(name), ip: ipStr(ROUTE_BASE + byName.size + 1), route };
		byName.set(r.name, r);
		byIp.set(r.ip, r);
	}
	const conns = new Set<() => void>();
	const innerPing = inner?.ping?.bind(inner);

	function fetchFor(host: string, route: FetchRoute, req: Req, signal: AbortSignal): Promise<Response> {
		if (typeof route !== "string") {
			const headers = new Headers();
			for (const [k, v] of req.headers) if (!HOP_HEADERS.has(k)) headers.append(k, v);
			const body = req.body !== undefined && req.method !== "GET" && req.method !== "HEAD" ? req.body : undefined;
			return Promise.resolve(route(new Request(`http://${host}${req.path}`, { method: req.method, headers, signal, ...(body ? { body } : {}) })));
		}
		const headers: [string, string][] = req.headers.filter(([k]) => FORWARD_HEADERS.includes(k));
		return fetch(route.replace(/\/+$/, "") + req.path, { method: req.method, headers, signal });
	}

	function serve(host: string, route: FetchRoute, ev: NetConnectionEvents): NetConnection {
		let text = "";                  // unparsed request bytes, one char per byte (textOf)
		const queue: Req[] = [];
		let guestEnded = false, closing = false, dead = false, running = false, scheduled = false;
		let paused = false, wake: (() => void) | null = null;
		let ctl: AbortController | null = null;

		const emit = (b: Uint8Array | string) => { if (!dead) ev.onData(typeof b === "string" ? enc.encode(b) : b); };
		const kill = () => {
			dead = true;
			conns.delete(abortAll);
			ctl?.abort();
			wake?.();
		};
		const finish = (err: Error | null) => {
			if (dead) return;
			kill();
			if (!err) ev.onEnd();
			ev.onClose(err);
		};
		const abortAll = () => finish(new Error("backend closed"));
		conns.add(abortAll);
		queueMicrotask(() => { if (!dead) ev.onConnect(); });

		// A request whose head has arrived and whose body is still arriving.
		let partial: Req | null = null;
		const bodies = typeof route !== "string";

		/** Completes `partial` from `text`: true when it is whole (or failed), false while more must come. */
		function takeBody(req: Req): boolean {
			if (typeof req.pending === "number") {
				if (text.length < req.pending) return false;
				req.body = bytesOf(text.slice(0, req.pending));
				text = text.slice(req.pending);
			} else {
				const got = readChunked(text);
				if (got === null) return false;
				if (typeof got === "number") {
					req.status = got;
					req.close = true;
					closing = true;
				} else {
					req.body = bytesOf(got.body);
					text = text.slice(got.used);
				}
			}
			delete req.pending;
			return true;
		}

		function parse(): void {
			while (!closing) {
				if (partial) {
					if (!takeBody(partial)) break;
					queue.push(partial);
					if (partial.close) closing = true;
					partial = null;
					continue;
				}
				text = text.replace(/^(\r\n)+/, "");
				const i = text.indexOf("\r\n\r\n");
				if (i < 0) {
					if (text.length > MAX_HEAD) { queue.push({ method: "GET", path: "/", headers: [], close: true, status: 431 }); closing = true; }
					break;
				}
				const req = parseHead(text.slice(0, i), bodies);
				text = text.slice(i + 4);
				if (req.pending !== undefined && !req.status) { partial = req; continue; }
				queue.push(req);
				if (req.close) closing = true;
			}
			if (closing) text = "";
		}

		function schedule(): void {
			if (scheduled || running) return;
			scheduled = true;
			queueMicrotask(() => { scheduled = false; void run(); });
		}

		async function run(): Promise<void> {
			if (running || dead) return;
			running = true;
			try {
				while (!dead && queue.length) await answer(queue.shift()!);
			} finally {
				running = false;
			}
			if (!dead && !queue.length && (closing || guestEnded)) finish(null);
		}

		function simple(req: Req, status: number, body = `${status} ${REASONS[status] ?? ""}\n`): void {
			const b = enc.encode(body);
			emit(`HTTP/1.1 ${status} ${REASONS[status] ?? ""}\r\nContent-Type: text/plain\r\nContent-Length: ${b.length}\r\n` +
				`Connection: ${req.close ? "close" : "keep-alive"}\r\n\r\n`);
			if (req.method !== "HEAD") emit(b);
		}

		async function answer(req: Req): Promise<void> {
			if (req.status) return simple(req, req.status);
			const c = (ctl = new AbortController());
			let res: Response;
			try {
				res = await fetchFor(host, route, req, c.signal);
			} catch (e) {
				if (dead) return;
				const msg = (e as Error)?.message ?? String(e);
				log?.(`[net] fetch http://${host}${req.path}: ${msg}`);
				return simple(req, 503, `fetch failed: ${msg}\n`);
			}
			if (dead) { res.body?.cancel().catch(() => {}); return; }
			const status = res.status;
			const len = res.headers.get("content-length"), coding = res.headers.get("content-encoding");
			const noBody = req.method === "HEAD" || status === 204 || status === 304 || status < 200;
			const chunked = !noBody && (len === null || coding !== null);
			let head = `HTTP/1.1 ${status} ${res.statusText || REASONS[status] || ""}\r\n`;
			if (len !== null && coding === null && status !== 204 && status !== 304) head += `Content-Length: ${len}\r\n`;
			else if (chunked) head += "Transfer-Encoding: chunked\r\n";
			for (const h of COPY_HEADERS) {
				const v = res.headers.get(h);
				if (v !== null) head += `${h}: ${v}\r\n`;
			}
			head += `Connection: ${req.close ? "close" : "keep-alive"}\r\n\r\n`;
			emit(head);
			if (noBody || !res.body) {
				res.body?.cancel().catch(() => {});
				if (chunked) emit("0\r\n\r\n");
				return;
			}
			const reader = res.body.getReader();
			try {
				for (;;) {
					while (paused && !dead) await new Promise<void>((r) => { wake = r; });
					if (dead) break;
					const { done, value } = await reader.read();
					if (dead || done) break;
					if (!value.length) continue;
					if (!chunked) { emit(value); continue; }
					const pre = enc.encode(`${value.length.toString(16)}\r\n`);
					const b = new Uint8Array(pre.length + value.length + 2);
					b.set(pre); b.set(value, pre.length); b[b.length - 2] = 13; b[b.length - 1] = 10;
					emit(b);
				}
				if (!dead && chunked) emit("0\r\n\r\n");
			} catch (e) {
				if (dead) return;
				log?.(`[net] fetch http://${host}${req.path}: ${(e as Error)?.message ?? e}`);
				finish(e instanceof Error ? e : new Error(String(e)));
			} finally {
				if (dead) reader.cancel().catch(() => {});
				if (ctl === c) ctl = null;
			}
		}

		return {
			write(u8) {
				if (dead || closing) return;
				text += textOf(u8);
				parse();
				schedule();
			},
			end() {
				if (dead) return;
				guestEnded = true;
				schedule();
			},
			destroy() { if (!dead) kill(); },
			pause() { paused = true; },
			resume() {
				paused = false;
				const w = wake;
				wake = null;
				w?.();
			},
			buffered: 0,
		};
	}

	/** UDP to a routed address: port unreachable. */
	function refusedUdp(ev: NetDatagramEvents): NetDatagramSocket {
		ev.onClose(Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }));
		return { send() {}, close() {} };
	}
	const innerUdp = inner?.udp?.bind(inner);

	return {
		...(innerUdp && {
			udp(addr: { host: string; port: number }, ev: NetDatagramEvents): NetDatagramSocket {
				return byIp.has(addr.host) || byName.has(normName(addr.host)) ? refusedUdp(ev) : innerUdp(addr, ev);
			},
		}),
		lookup(name) {
			const r = byName.get(normName(name));
			if (r) return Promise.resolve([r.ip]);
			return inner ? inner.lookup(name) : Promise.reject({ code: "ENOTFOUND" });
		},
		connect(addr, ev) {
			const r = byIp.get(addr.host) ?? byName.get(normName(addr.host));
			if (r && addr.port === 80) return serve(r.name, r.route, ev);
			// Another port (https): the real host, by name, as its address here is a routed one.
			if (r) return inner ? inner.connect({ ...addr, host: r.name }, ev) : refused(ev, `connection refused (${r.name} serves port 80 only)`);
			return inner ? inner.connect(addr, ev) : refused(ev, "connection refused");
		},
		// The reserved addresses answer pings, but only next to an inner
		// backend that pings: without one, NetStack refuses them all at once.
		...(innerPing && {
			ping: (host: string, timeoutMs: number) => byIp.has(host) ? Promise.resolve(true) : innerPing(host, timeoutMs),
		}),
		close() {
			for (const abort of [...conns]) abort();
			inner?.close?.();
		},
	};
}
