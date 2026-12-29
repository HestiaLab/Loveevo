// A user-selected file handle stays in this invocation and is never stored.
window.bookFiles = {
    supported: () => !!window.showSaveFilePicker && !!crypto.subtle,
    async pick(encrypted) {
        const suffix = encrypted ? '.loveevo' : '.zip';
        try {
            return await window.showSaveFilePicker({
                suggestedName: 'loveevo-backup-' + Date.now() + suffix
            });
        } catch (error) {
            if (error.name === 'AbortError') return null;
            throw error;
        }
    },
    async write(handle, reference, length) {
        const target = await handle.createWritable();
        const chunks = [];
        try {
            const stream = await reference.stream();
            for await (const bytes of stream) {
                const hash = await crypto.subtle.digest('SHA-256', bytes);
                await target.write(bytes);
                chunks.push({ size: bytes.byteLength, hash: new Uint8Array(hash) });
            }
            await target.close();
        } catch (error) {
            await target.abort().catch(() => {});
            throw error;
        }

        const saved = await handle.getFile();
        let position = 0;
        for (const { size, hash } of chunks) {
            const bytes = await saved.slice(position, position + size).arrayBuffer();
            const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
            if (!digest.every((value, i) => value === hash[i])) throw Error('文件回读校验失败，请重新导出。');
            position += size;
        }
        if (saved.size !== length || position !== length) throw Error('文件未完整保存，请重新导出。');
    }
};
