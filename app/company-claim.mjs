const labels = {
  交通: 'Transportation', 交通運輸: 'Transportation', Transport: 'Transportation',
  餐飲: 'Meal', 住宿: 'Accommodation', 文具: 'Stationery',
  雜項: 'Miscellaneous', 未分類: 'Uncategorized',
};

export function claimCategory(value) {
  return labels[value?.trim()] || value?.trim() || 'Uncategorized';
}

export function isCompanySheet(sheet) {
  return ['Date', 'Project', 'Description', 'People', 'Transportation', 'From Place', 'To Place', 'Expense ($)']
    .every((label, i) => sheet.getCell(5, i + 3).text.trim() === label);
}

export function fillCompanySheet(sheet, items, month, employee, clear) {
  let total = 7;
  while (total <= sheet.rowCount && sheet.getCell(total, 9).text.trim().toLowerCase() !== 'total') total++;
  if (total > sheet.rowCount) throw new Error('公司範本搵唔到 Total 行');
  const end = 7 + items.length;
  if (end > total) {
    sheet.insertRows(total, Array.from({ length: end - total }, () => []), 'i+');
    total = end;
  } else if (clear && end < total) {
    sheet.spliceRows(end, total - end);
    total = end;
  }
  sheet.getCell('D1').value = employee;
  sheet.getCell('D2').value = new Date(month + '-01T00:00:00Z');
  sheet.getCell('D2').numFmt = 'yyyy-mm';
  items.forEach((item, i) => {
    const category = claimCategory(item.category);
    const values = [i + 1, new Date(item.date + 'T00:00:00Z'), item.project || '',
      [category, item.merchant].filter(Boolean).join(' - '), employee, '', '', '', Number(item.amount)];
    values.forEach((value, j) => { sheet.getCell(7 + i, 2 + j).value = value; });
    sheet.getCell(7 + i, 3).numFmt = 'yyyy-mm-dd';
  });
  for (let r = end; r < total; r++) {
    for (let c = 2; c <= 10; c++) sheet.getCell(r, c).value = null;
  }
  const result = items.reduce((sum, item) => sum + Number(item.amount), 0);
  sheet.getCell(total, 10).value = { formula: 'SUM(J7:J' + (end - 1) + ')', result };
  sheet.getCell(total, 10).numFmt = '#,##0.00';
  sheet.pageSetup.printArea = 'A1:J' + Math.max(total, sheet.actualRowCount);
}
