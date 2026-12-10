import { isUtf8 } from 'node:buffer';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { isMoodleUrl, isSignIn, MireaError, origin } from './browser.mjs';

function fileUrl(value) {
    const url = URL.parse(value);
    if (!url || !isMoodleUrl(url) || !/^\/pluginfile\.php\/\d+\/[\w]+\/[\w]+\/.+/.test(url.pathname)) return null;
    url.search = '';
    url.hash = '';
    return url;
}

function cleanName(value) {
    const name = value.replace(/[/\\\x00-\x1f\x7f]/g, '_').trim();
    return name && name !== '.' && name !== '..' ? name : null;
}

function pathName(url) {
    try { return cleanName(decodeURIComponent(url.pathname.split('/').at(-1))); }
    catch { return null; }
}

export function attachment(value, label) {
    const url = fileUrl(value);
    if (!url) return null;
    return { id: `file:${Buffer.from(url.pathname).toString('base64url')}`, name: label || pathName(url) || 'Attachment' };
}

export function parseMaterialId(value) {
    const module = /^(resource|folder):([1-9]\d*)$/.exec(value);
    if (module) {
        const [, type, id] = module;
        const path = type === 'folder' ? '/mod/folder/download_folder.php' : '/mod/resource/view.php';
        return { type, id, url: new URL(`${path}?id=${id}${type === 'resource' ? '&redirect=1' : ''}`, origin) };
    }
    if (!/^file:[\w-]+$/.test(value) || value.length > 8192) return null;
    const buffer = Buffer.from(value.slice(5), 'base64url');
    if (buffer.toString('base64url') !== value.slice(5)) return null;
    const path = buffer.toString('utf8');
    const url = fileUrl(origin + path);
    return url?.pathname === path ? { type: 'file', url } : null;
}

function dispositionName(header) {
    const encoded = /(?:^|;)\s*filename\*=UTF-8'[^']*'([^;]+)/i.exec(header)?.[1];
    if (encoded) {
        try { const name = cleanName(decodeURIComponent(encoded.trim())); if (name) return name; }
        catch { /* Use filename below if filename* is malformed. */ }
    }
    const match = /(?:^|;)\s*filename=(?:"([^"\r\n]*)"|([^;\r\n]+))/i.exec(header);
    if (!match) return null;
    let name = match[1] ?? match[2];
    // Legacy filename= headers can carry raw UTF-8, exposed as Latin-1 by HTTP.
    // Keep genuine Latin-1 and already-decoded Unicode names unchanged.
    if (/[\x80-\xff]/.test(name) && !/[^\x00-\xff]/.test(name)) {
        const bytes = Buffer.from(name, 'latin1');
        if (isUtf8(bytes)) name = bytes.toString('utf8');
    }
    return cleanName(name);
}

export async function download(page, id, material) {
    let { url } = material;
    for (let hop = 0; hop < 3; hop++) {
        if (url.pathname.startsWith('/pluginfile.php/')) url.searchParams.set('forcedownload', '1');
        const response = await page.request.get(url.href, { maxRedirects: 0 });
        try {
            const status = response.status();
            const headers = response.headers();
            if (status >= 300 && status < 400 && headers.location) {
                const target = new URL(headers.location, url);
                if (isSignIn(target)) throw new MireaError('AUTH_REQUIRED', 'The Moodle session has expired. Run login, then retry.');
                url = fileUrl(target.href);
                if (!url) throw new MireaError('NOT_AVAILABLE', 'Moodle did not provide a same-site attachment.');
                continue;
            }
            const disposition = headers['content-disposition'] ?? '';
            const filename = dispositionName(disposition)
                ?? (url.pathname.startsWith('/pluginfile.php/') ? pathName(url) : null)
                ?? (material.type === 'folder' ? `folder-${material.id}.zip` : null);
            const html = /^(?:text\/html|application\/xhtml\+xml)\b/i.test(headers['content-type'] ?? '');
            if (status !== 200 || !filename || (html && !/^attachment\b/i.test(disposition))) {
                throw new MireaError('NOT_AVAILABLE', 'Moodle did not return a downloadable file for this ID.');
            }
            const path = resolve(filename);
            const bytes = await response.body();
            try {
                await writeFile(path, bytes, { flag: 'wx' });
            } catch (error) {
                if (error.code === 'EEXIST') throw new MireaError('FILE_EXISTS', 'The destination file already exists. Nothing was overwritten.');
                throw new MireaError('DOWNLOAD_FAILED', 'Could not write the download to the current directory.');
            }
            return { id, filename, path, bytes: bytes.length };
        } finally {
            await response.dispose();
        }
    }
    throw new MireaError('NOT_AVAILABLE', 'The Moodle attachment redirected too many times.');
}
