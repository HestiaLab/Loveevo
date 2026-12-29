// A bounded canvas, with only one full-size photo decoded at a time.
window.renderYear = async report => {
    const canvas = document.createElement('canvas');
    canvas.width = 1800;
    canvas.height = 4500 + 85 * report.dates.length;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff7f2';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    function line(text, y, size = 50, x = 100, width = 1600, ink = '#482638') {
        ctx.fillStyle = ink;
        ctx.font = '500 ' + size + 'px serif';
        const chars = Array.from(text);
        while (chars.length && ctx.measureText(chars.join('') + '…').width > width) chars.pop();
        const shown = chars.join('');
        ctx.fillText(shown === text ? text : shown + '…', x, y, width);
    }
    line(report.year + '   /   我们的故事', 200, 108);
    line([report.names, report.days == null ? '' : '在一起 ' + report.days + ' 天'].filter(Boolean).join('  ·  '), 330, 64);
    line(report.summary, 460);
    line([report.place, report.mood].filter(Boolean).join('   /   '), 560);
    line(report.stages, 650);
    const peak = Math.max(1, ...report.months.map(m => m.count));
    let y = 760;
    for (const m of report.months) {
        ctx.fillStyle = '#f4dbe0';
        ctx.fillRect(100, y, 1150 * m.count / peak, 14);
        line(m.month + ' 月    /    ' + m.count + ' 篇', y + 100, 46, 100, 1100, '#964062');
        line(m.title || '—', y + 200, 60, 100, 1130);
        if (m.photo) {
            const db = await openDatabase();
            const record = await requestResult(db.transaction('photos').objectStore('photos').get(m.photo));
            const image = await createImageBitmap(record.blob);
            try {
                const ratio = Math.min(410 / image.width, 260 / image.height);
                ctx.drawImage(image, 1290, y, image.width * ratio, image.height * ratio);
            } finally { image.close(); }
        }
        y += 300;
    }
    for (const date of report.dates) { line(date, y); y += 85; }
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    canvas.width = 0;
    const data = await loveevo.loadData();
    if (!blob || data?.revision !== report.revision || data.preferences.privacyMode) throw Error('资料已更改');
    loveevo.downloadFile(blob, 'Loveevo-' + report.year + '.png', 'image/png');
};
