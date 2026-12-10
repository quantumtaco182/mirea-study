import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { request } from 'playwright-core';
import { download } from './materials.mjs';

test('download preserves HTTP attachment filenames and never overwrites', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'mirea-filenames-'));
    const previousDirectory = process.cwd();
    process.chdir(directory);
    t.after(async () => {
        process.chdir(previousDirectory);
        await rm(directory, { recursive: true, force: true });
    });

    const cyrillic = 'Пример. Документы..pdf';
    const rawUtf8 = Buffer.from(cyrillic).toString('latin1');
    const cases = [
        { name: 'raw UTF-8 quoted', header: `attachment; filename="${rawUtf8}"`, expected: cyrillic },
        { name: 'raw UTF-8 unquoted', header: `attachment; filename=${rawUtf8}`, expected: cyrillic },
        { name: 'extended UTF-8 wins', header: `attachment; filename="fallback.pdf"; filename*=UTF-8''${encodeURIComponent(cyrillic)}`, expected: cyrillic },
        { name: 'malformed extended falls back', header: `attachment; filename*=UTF-8''%FF; filename="${rawUtf8}"`, expected: cyrillic },
        { name: 'Latin-1 stays intact', header: 'attachment; filename="café.pdf"', expected: 'café.pdf' },
        { name: 'ASCII stays intact', header: 'attachment; filename="notes.pdf"', expected: 'notes.pdf' },
        { name: 'decoded name is sanitized', header: `attachment; filename="../${rawUtf8}"`, expected: `.._${cyrillic}` },
        { name: 'URL filename fallback', header: null, expected: cyrillic },
    ];
    const payload = Buffer.from('%PDF-1.7\nfilename regression\n');
    const server = createServer((req, res) => {
        const index = Number(new URL(req.url, 'http://localhost').searchParams.get('case'));
        const { header } = cases[index];
        // Write exact header bytes, independent of Node's header serialization.
        const headers = [
            'HTTP/1.1 200 OK',
            'Content-Type: application/pdf',
            `Content-Length: ${payload.length}`,
            'Connection: close',
        ];
        if (header) headers.push(`Content-Disposition: ${header}`);
        res.socket.end(Buffer.concat([
            Buffer.from(`${headers.join('\r\n')}\r\n\r\n`, 'latin1'),
            payload,
        ]));
    });
    t.after(async () => {
        server.closeAllConnections();
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const client = await request.newContext();
    t.after(() => client.dispose());

    for (const [index, entry] of cases.entries()) {
        await t.test(entry.name, async () => {
            const url = new URL(`http://127.0.0.1:${server.address().port}/pluginfile.php/1/mod_assign/introattachment/0/${encodeURIComponent(cyrillic)}?case=${index}`);
            const material = { type: 'file', url };
            const result = await download({ request: client }, 'file:test', material);
            // Exercise the same JSON serialization used by the CLI caller.
            const output = JSON.parse(JSON.stringify({ ok: true, data: result }));
            assert.equal(output.data.filename, entry.expected);
            assert.equal(output.data.path, join(directory, entry.expected));
            assert.equal(output.data.bytes, payload.length);
            assert.deepEqual(await readFile(output.data.path), payload);
            await assert.rejects(download({ request: client }, 'file:test', material), { code: 'FILE_EXISTS' });
            assert.deepEqual(await readFile(output.data.path), payload);
            await rm(output.data.path);
        });
    }
});
