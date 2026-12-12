import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

async function runCases() {
  const results = [];
  const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("");
  const encoder = new TextEncoder();
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const metadata = r => [
    r.status, r.statusText, r.ok, r.type, r.url, r.redirected, [...r.headers],
  ];
  const readers = {
    text: r => r.text(),
    bytes: async r => hex((await r.bytes())),
    arrayBuffer: async r => hex(new Uint8Array(await r.arrayBuffer())),
    json: r => r.json(),
    formData: async r => [...(await r.formData()).entries()],
    blob: async r => {
      const b = await r.blob();
      return [b.type, b.size, hex(new Uint8Array(await b.arrayBuffer()))];
    },
  };
  async function test(name, make, first, second, reverse = false) {
    try {
      const r = make();
      const meta = metadata(r);
      check(!r.bodyUsed, 'fresh response already consumed');
      check(r.ok === (r.status >= 200 && r.status < 300), 'incorrect ok');
      const c = r.clone();
      check(JSON.stringify(metadata(c)) === JSON.stringify(meta), 'clone metadata differs');
      check(!r.bodyUsed && !c.bodyUsed, 'clone disturbed body');
      check(r.headers !== c.headers, 'shared headers');
      c.headers.set('x-clone-only', 'yes');
      check(!r.headers.has('x-clone-only'), 'clone header mutation leaked');
      const [a, b] = reverse ? [c, r] : [r, c];
      const x = await readers[first](a);
      check(a.bodyUsed && !b.bodyUsed, 'first read disturbed wrong body');
      const y = await readers[second](b);
      check(a.bodyUsed && b.bodyUsed, 'second read did not consume body');
      if (first === second) check(JSON.stringify(x) === JSON.stringify(y), 'clone data differs');
      results.push([name, meta, x, y]);
    } catch (error) {
      throw new Error(`${name}: ${error.name}: ${error.message}`);
    }
  }

  const texts = [
    '', 'hello', 'a\0b', '\r\n\t', 'café', 'e\u0301', '日本語', 'हिन्दी',
    '😀🚀', '\uFEFFhello', '\uFEFF\uFEFFx', 'x\uFEFFy', '\uD800', '\uDC00',
    'a\uD800b\uDC00c', '𐀀', 'a'.repeat(4097), 'é😀'.repeat(513),
  ];
  for (const [i, s] of texts.entries()) {
    await test(`string/${i}`, () => new Response(s), 'text', 'bytes', i % 2);
    await test(`encoded/${i}`, () => new Response(encoder.encode(s)), 'arrayBuffer', 'text', !(i % 2));
  }

  const sequences = [
    [], [0], [255], [128, 191], [192, 175], [226, 130], [240, 159, 152],
    [237, 160, 128], [244, 144, 128, 128], [226, 40, 161], [239, 187, 191],
    [239, 187, 191, 65, 255], [239, 187], [65, 0, 66], [240, 159, 152, 128],
    Array.from({ length: 256 }, (_, i) => i),
  ];
  for (const [i, seq] of sequences.entries()) {
    for (const kind of ['bytes', 'view', 'buffer']) {
      await test(`${kind}/${i}`, () => {
        const raw = new Uint8Array([17, 34, ...seq, 51, 68]);
        const body = kind === 'bytes' ? raw.subarray(2, -2)
          : kind === 'view' ? new DataView(raw.buffer, 2, seq.length)
          : raw.buffer.slice(2, -2);
        const r = new Response(body);
        raw.fill(0);
        return r;
      }, 'text', i % 2 ? 'bytes' : 'arrayBuffer', i % 2);
    }
  }

  const values = [
    null, true, false, 0, -0, 1.25, NaN, Infinity, '😀', '\uD800',
    [], [1, undefined, null], {}, { z: 1, a: 'é', omitted: undefined },
    { nested: [{ x: '\n"\\' }], flag: false }, { toJSON() { return [42]; } },
  ];
  const statuses = [200, 201, 202, 299, 300, 404, 500, 599];
  for (const [i, value] of values.entries()) {
    const status = statuses[i % statuses.length];
    const headers = i % 3 ? {} : { 'Content-Type': 'application/problem+json' };
    await test(`json/${i}`, () => Response.json(value, { status, headers, statusText: 'Test' }),
      'json', 'text', i % 2);
  }

  const forms = [
    '', 'a=1', 'a=1&a=2', 'a+b=c+d', '=x&empty=&bare', '&&a=b&&',
    'x=%E2%82%AC', 'x=%FF%80', 'x=%2B%26%3D', 'x=%ZZ&y=%', 'a=b=c',
    'emoji=😀&nul=%00', 'x=%EF%BB%BFabc', 'a=1;b=2',
  ];
  for (const [i, s] of forms.entries()) {
    await test(`form/${i}`, () => new Response(s, {
      headers: { 'Content-Type': 'Application/X-Www-Form-Urlencoded; charset=UTF-8' },
    }), 'formData', 'text', i % 2);
    await test(`params/${i}`, () => new Response(new URLSearchParams(s)), 'formData', 'bytes', !(i % 2));
  }

  const types = ['', 'TEXT/PLAIN', 'application/octet-stream', 'text/plain;charset=UTF-8', 'x/é'];
  for (const [i, type] of types.entries()) {
    for (const override of [false, true]) {
      const headers = override ? { 'Content-Type': 'IMAGE/PNG', 'X-Test': '  value  ' } : {};
      await test(`blob/${i}/${override}`, () => new Response(
        new Blob(['\uFEFFé', new Uint8Array([0, 255])], { type }), { headers }),
      'blob', 'bytes', override);
    }
  }
  return results;
}

if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Requires Node.js 24 or newer');
if (process.argv.length !== 3) throw new Error('Usage: node response-interop.mjs <path-to-forge.exe>');
const forge = resolve(process.argv[2]);
const dir = mkdtempSync(join(tmpdir(), 'forge-response-'));
try {
  const script = join(dir, 'response-interop.js');
  writeFileSync(script, `${runCases.toString()}\nconsole.log(JSON.stringify(await runCases()));\n`);
  const expected = JSON.parse(JSON.stringify(await runCases()));
  const output = execFileSync(forge, [script], {
    cwd: dir, encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
  });
  const actual = JSON.parse(output.trim());
  if (!Array.isArray(actual) || actual.length !== expected.length)
    throw new Error(`Expected ${expected.length} cases, received ${actual?.length}`);
  // Node 24.11.1 consumes both leading BOMs. The Encoding Standard
  // https://encoding.spec.whatwg.org/#utf-8-decode consumes exactly one.
  let differences = 0;
  for (const [label, field] of [['string/10', 2], ['encoded/10', 3]]) {
    const row = expected.find(r => r[0] === label);
    if (row[field] === 'x') ++differences;
    row[field] = '\uFEFFx';
  }
  const failures = expected.flatMap((row, i) => isDeepStrictEqual(row, actual[i]) ? [] : [i]);
  if (failures.length) {
    for (const i of failures.slice(0, 5)) {
      console.error(`${expected[i][0]}\nExpected: ${JSON.stringify(expected[i])}\nForge: ${JSON.stringify(actual[i])}`);
    }
    throw new Error(`${failures.length}/${expected.length} Response cases failed`);
  }
  console.log(`Response interop: ${expected.length} cases passed, ${differences} known BOM differences from Node`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
