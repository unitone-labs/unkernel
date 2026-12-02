// SPDX-License-Identifier: MIT
// fetchRoutes with request bodies: a function route receives the guest's
// POST, PUT, PATCH, DELETE and OPTIONS with their body (Content-Length or
// chunked), and answers with a streamed response; a string route keeps
// GET and HEAD only.
import test from "node:test";
import assert from "node:assert/strict";
import { fetchRoutes, MAX_BODY, type FetchRoute } from "../js/core/net-fetch.ts";
import type { NetConnection, NetConnectionEvents } from "../js/core/net.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Opens a connection to `name`:80 and collects what the route answers. */
function open(routes: Record<string, FetchRoute>, name = "gw.test") {
	const fr = fetchRoutes(undefined, routes);
	let out = "";
	let closed = false;
	let resolveClosed!: () => void;
	const done = new Promise<void>((r) => { resolveClosed = r; });
	const ev: NetConnectionEvents = {
		onConnect() {},
		onData(b) { out += dec.decode(b); },
		onEnd() {},
		onClose() { closed = true; resolveClosed(); },
	};
	const conn: NetConnection = fr.connect({ host: name, port: 80 }, ev);
	return {
		send: (s: string | Uint8Array) => conn.write(typeof s === "string" ? enc.encode(s) : s),
		end: () => conn.end(),
		text: () => out,
		closed: () => closed,
		done,
		/** Until `pred` holds on what arrived, or 2 s. */
		async until(pred: (s: string) => boolean): Promise<string> {
			const t = Date.now();
			while (!pred(out)) {
				if (Date.now() - t > 2000) throw new Error(`timed out; got:\n${out}`);
				await new Promise((r) => setTimeout(r, 5));
			}
			return out;
		},
	};
}

/** A route that answers with the method, the path and the body it got. */
const echo: FetchRoute = async (req) =>
	new Response(`${req.method} ${new URL(req.url).pathname} ${req.headers.get("content-type") ?? "-"} [${await req.text()}]`, {
		headers: { "content-type": "text/plain" },
	});

test("fetchRoutes: a function route receives a POST body sent with Content-Length", async () => {
	const c = open({ "gw.test": echo });
	const body = '{"arch":"aarch64"}';
	c.send(`POST /v1/pair/start HTTP/1.1\r\nHost: gw.test\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
	const out = await c.until((s) => s.includes("]"));
	assert.match(out, /^HTTP\/1\.1 200/);
	assert.ok(out.includes(`POST /v1/pair/start application/json [${body}]`), out);
});

test("fetchRoutes: a body that arrives in pieces, and a chunked body, are read whole", async () => {
	const c = open({ "gw.test": echo });
	c.send("POST /a HTTP/1.1\r\nHost: gw.test\r\nContent-Length: 10\r\n\r\nhello");
	await new Promise((r) => setTimeout(r, 20));
	assert.equal(c.text(), "", "nothing is answered before the body is whole");
	c.send("world");
	await c.until((s) => s.includes("[helloworld]"));

	c.send("PUT /b HTTP/1.1\r\nHost: gw.test\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n5\r\nhel");
	c.send("lo\r\n6;ext=1\r\n world\r\n0\r\n\r\n");
	await c.until((s) => s.includes("[hello world]"));
	assert.match(c.text(), /PUT \/b - \[hello world\]/);
});

test("fetchRoutes: binary bodies keep every byte", async () => {
	const seen: number[][] = [];
	const c = open({ "gw.test": async (req) => { seen.push([...new Uint8Array(await req.arrayBuffer())]); return new Response("ok"); } });
	const bytes = new Uint8Array([0, 1, 127, 128, 200, 255, 13, 10]);
	c.send(`POST /bin HTTP/1.1\r\nHost: gw.test\r\nContent-Length: ${bytes.length}\r\nConnection: close\r\n\r\n`);
	c.send(bytes);
	await c.until((s) => s.includes("\r\nok\r\n"));
	assert.deepEqual(seen[0], [...bytes]);
});

test("fetchRoutes: pipelined requests with bodies are answered in order", async () => {
	const c = open({ "gw.test": echo });
	c.send("POST /1 HTTP/1.1\r\nContent-Length: 1\r\n\r\nA" + "DELETE /2 HTTP/1.1\r\n\r\n" + "PATCH /3 HTTP/1.1\r\nContent-Length: 1\r\nConnection: close\r\n\r\nC");
	const out = await c.until((s) => s.includes("[C]"));
	const order = [...out.matchAll(/(POST|DELETE|PATCH) \/(\d)/g)].map((m) => m[2]);
	assert.deepEqual(order, ["1", "2", "3"]);
});

test("fetchRoutes: a body larger than MAX_BODY answers 413 and closes", async () => {
	const c = open({ "gw.test": echo });
	c.send(`POST /big HTTP/1.1\r\nContent-Length: ${MAX_BODY + 1}\r\n\r\n`);
	const out = await c.until((s) => s.includes("413"));
	assert.match(out, /^HTTP\/1\.1 413/);
	await c.done;
	assert.ok(c.closed());

	const d = open({ "gw.test": echo });
	d.send(`POST /big HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n${(MAX_BODY + 1).toString(16)}\r\n`);
	await d.until((s) => s.includes("413"));
});

test("fetchRoutes: a string route still answers 405 to anything but GET and HEAD", async () => {
	const c = open({ "mirror.test": "https://example.invalid/" }, "mirror.test");
	c.send("POST /x HTTP/1.1\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi");
	const out = await c.until((s) => s.includes("405"));
	assert.match(out, /^HTTP\/1\.1 405/);
});

test("fetchRoutes: malformed framing is a 400 (both headers, a bad length, a bad chunk size)", async () => {
	for (const head of [
		"POST / HTTP/1.1\r\nContent-Length: 1\r\nTransfer-Encoding: chunked\r\n\r\n",
		"POST / HTTP/1.1\r\nContent-Length: -1\r\n\r\n",
		"POST / HTTP/1.1\r\nTransfer-Encoding: gzip\r\n\r\n",
	]) {
		const c = open({ "gw.test": echo });
		c.send(head);
		assert.match(await c.until((s) => s.includes("400")), /^HTTP\/1\.1 400/, head);
	}
	const c = open({ "gw.test": echo });
	c.send("POST / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n");
	assert.match(await c.until((s) => s.includes("400")), /^HTTP\/1\.1 400/);
});

test("fetchRoutes: a POST's streamed answer reaches the guest as it is written (a long poll, an event stream)", async () => {
	let push!: (s: string) => void;
	let finish!: () => void;
	const c = open({
		"gw.test": () => new Response(new ReadableStream<Uint8Array>({
			start(ctl) {
				push = (s) => ctl.enqueue(enc.encode(s));
				finish = () => ctl.close();
			},
		}), { headers: { "content-type": "text/event-stream" } }),
	});
	c.send("POST /v1/instances/stream HTTP/1.1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
	await c.until((s) => s.includes("chunked"));
	push("event: ping\n\n");
	await c.until((s) => s.includes("event: ping"));
	push("event: run\n\n");
	await c.until((s) => s.includes("event: run"));
	finish();
	await c.until((s) => s.endsWith("0\r\n\r\n"));
});
