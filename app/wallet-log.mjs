export function readWalletLog(text, existing) {
  const known = new Set(existing.map(row => row.id));
  const added = [];
  let skipped = 0;
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const match = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d:\d\d\.\d{3})\s*\|\s*(?:(?:HKD|HK\$|\$)\s*)?((?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?)\s*\|(.*)$/i.exec(line);
    const fail = () => { throw new Error('第 ' + (index + 1) + ' 行格式有誤。請核對時間及港幣金額，今次未匯入。'); };
    if (!match) fail();
    const [, date, time, price, name] = match;
    const stamp = date + 'T' + time;
    const instant = new Date(stamp + 'Z');
    const amount = Number(price.replaceAll(',', ''));
    if (!Number.isFinite(+instant) || instant.toISOString() !== stamp + 'Z' ||
        amount <= 0 || !Number.isSafeInteger(Math.round(amount * 100))) fail();
    const merchant = name.trim() || 'Apple Pay';
    const id = JSON.stringify(['wallet-local', stamp, amount, merchant]);
    if (known.has(id)) { skipped++; continue; }
    known.add(id);
    added.push({ id, date, merchant, amount, project: '', category: 'Uncategorized',
      scope: 'PERSONAL', claimStatus: 'UNCLAIMED', base64Image: '', uploadedAt: new Date().toISOString() });
  }
  if (!added.length && !skipped) throw new Error('檔案入面未有交易。');
  return { added, skipped };
}
